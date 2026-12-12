import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createAgentInput, createTranscript, DEMO_MESSAGES, DEMO_ORIGIN, DEMO_PLAN, DEMO_REFERENCE_DATE, isValidOrigin } from './meetcue.mjs';

const assets = {
  '/': ['index.html', 'text/html'],
  '/styles.css': ['styles.css', 'text/css'],
  '/app.mjs': ['app.mjs', 'text/javascript'],
  '/meetcue.mjs': ['meetcue.mjs', 'text/javascript'],
};

export function getAgentConfig(env) {
  const url = env.MEETCUE_AGENT_URL?.trim();
  const key = env.MEETCUE_AGENT_KEY?.trim();
  if (!url && !key) return null;
  if (!url || !key) throw new Error('MEETCUE_AGENT_URL과 MEETCUE_AGENT_KEY를 함께 설정해 주세요.');
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || endpoint.pathname !== '/agent/v1/run'
      || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('HTTPS 운영 Endpoint의 /agent/v1/run 호출 주소를 사용해 주세요.');
  }
  return { url: endpoint.href, key };
}

function hasText(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

function isPlanOutput(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return false;
  if (hasText(plan.clarification)) return true;
  if (plan.can_plan === false || ['취소', '취소됨'].includes(plan.agreement_status)) {
    return hasText(plan.agreement_status) || hasText(plan.route_status);
  }
  return [plan.date, plan.time, plan.place].every(hasText)
    && (plan.can_plan === true || plan.agreement_status === '확정' || hasText(plan.route_status));
}

function getPlan(payload) {
  const groups = Array.isArray(payload?.outputs) ? payload.outputs : [];
  const messages = groups.flatMap((group) => Array.isArray(group?.outputs) ? group.outputs : [])
    .map((output) => output?.results?.message?.text)
    .filter(hasText);
  if (!messages.length) {
    throw new Error('에이전트 응답이 비어 있어요. 약속과 출발지를 확인하고 다시 실행해 주세요.');
  }
  let statusMessage;
  for (const message of messages) {
    const trimmed = message.trim();
    try {
      const plan = JSON.parse(trimmed.replace(/^```(?:json)?\s*|\s*```$/gi, ''));
      if (isPlanOutput(plan)) return plan;
    } catch {
      if (!statusMessage && trimmed.length <= 300 && !/^[\[{"`]/.test(trimmed)) statusMessage = trimmed;
    }
  }
  if (statusMessage) return { clarification: statusMessage };
  throw new Error('에이전트 응답에서 출발 계획을 읽지 못했어요.');
}

export async function requestPlan({ transcript, origin, sessionId, includeTaxi }, config, fetchPlan = fetch) {
  const response = await fetchPlan(config.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': config.key },
    body: JSON.stringify({
      input_value: createAgentInput(transcript, origin, includeTaxi), input_type: 'chat', output_type: 'chat',
      ...(typeof sessionId === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(sessionId) ? { session_id: sessionId } : {}),
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error(`에이전트 호출이 실패했어요 (HTTP ${response.status}).`);
  return getPlan(await response.json());
}

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function createLiveRequestLimiter({ maxRequests, windowSeconds }) {
  let requestCount = 0;
  let resetAt = 0;
  return () => {
    const now = Date.now();
    if (now >= resetAt) {
      requestCount = 0;
      resetAt = now + windowSeconds * 1000;
    }
    if (requestCount >= maxRequests) return Math.ceil((resetAt - now) / 1000);
    requestCount += 1;
    return 0;
  };
}

export function buildServer(config = null, fetchPlan = fetch, liveRequestLimit = null) {
  const reserveLiveRequest = liveRequestLimit ? createLiveRequestLimiter(liveRequestLimit) : null;
  return createServer(async (req, res) => {
    const path = req.url?.split('?')[0];
    if (req.method === 'GET' && Object.hasOwn(assets, path)) {
      const [file, type] = assets[path];
      const body = await readFile(new URL(`./${file}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    if (req.method === 'GET' && path === '/api/status') return reply(res, 200, { live: Boolean(config) });
    if (req.method !== 'POST' || path !== '/api/plan') return reply(res, 404, { error: '요청 경로를 찾을 수 없어요.' });

    if (req.headers['sec-fetch-site'] === 'cross-site' || !req.headers['content-type']?.startsWith('application/json')) {
      return reply(res, 415, { error: 'MeetCue 화면에서 요청해 주세요.' });
    }
    let input;
    try {
      let bytes = 0;
      const chunks = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes <= 96000) chunks.push(chunk);
      }
      if (bytes > 96000) return reply(res, 413, { error: '대화가 너무 길어요.' });
      input = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return reply(res, 400, { error: '요청을 읽지 못했어요.' });
    }
    if (!isValidOrigin(input?.origin) || typeof input?.transcript !== 'string' || !input.transcript.trim()) {
      return reply(res, 422, { error: '약속 대화와 유효한 출발지를 확인해 주세요.' });
    }
    if (!config) {
      const { origin, transcript } = input;
      const matchesExample = origin.source === 'saved_origin' && origin.longitude === DEMO_ORIGIN.longitude
        && origin.latitude === DEMO_ORIGIN.latitude && transcript === createTranscript(DEMO_MESSAGES, DEMO_REFERENCE_DATE);
      if (matchesExample) return reply(res, 200, { mode: 'preview', plan: DEMO_PLAN });
      return reply(res, 503, { error: '운영 Endpoint를 연결하면 선택한 출발지에서 실제 경로를 조회할 수 있어요.' });
    }
    const retryAfter = reserveLiveRequest?.();
    if (retryAfter) {
      return reply(res, 429, { error: '실제 경로 조회 한도에 도달했어요. 나중에 다시 시도해 주세요.' }, { 'Retry-After': retryAfter });
    }
    try {
      return reply(res, 200, { mode: 'live', plan: await requestPlan(input, config, fetchPlan) });
    } catch (error) {
      const message = error.name === 'TimeoutError' ? '에이전트 응답 시간이 초과됐어요.' : error.message;
      return reply(res, 502, { error: message });
    }
  });
}

function readPositiveInteger(value, name, fallback, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new Error(`${name}에는 ${max} 이하의 양의 정수를 입력해 주세요.`);
  }
  return number;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const platformPort = env.PORT?.trim();
  const port = Number(platformPort || env.MEETCUE_PORT || 4178);
  const host = platformPort ? '0.0.0.0' : '127.0.0.1';
  const liveRequestLimit = platformPort ? {
    maxRequests: readPositiveInteger(env.MEETCUE_LIVE_REQUEST_LIMIT, 'MEETCUE_LIVE_REQUEST_LIMIT', 100),
    windowSeconds: readPositiveInteger(env.MEETCUE_LIVE_WINDOW_SECONDS, 'MEETCUE_LIVE_WINDOW_SECONDS', 86_400, 31_536_000),
  } : null;
  const server = buildServer(getAgentConfig(env), fetch, liveRequestLimit);
  server.listen(port, host, () => {
    console.log(`MeetCue http://${platformPort ? host : 'localhost'}:${server.address().port}`);
  });
}
