export const DEMO_ORIGIN = Object.freeze({
  label: '죽전역',
  source: 'saved_origin',
  longitude: 127.10738,
  latitude: 37.32458,
});

export const DEMO_MESSAGES = Object.freeze([
  { sender: '윤정', text: '이번 토요일에 판교에서 커피 한잔할래?' },
  { sender: '민지', text: '좋아! 저녁 6시에 판교역 1번 출구 어때?' },
  { sender: '윤정', text: '6시는 좀 빠듯해. 7시는 어때?' },
  { sender: '윤정', text: '날도 추운데 역 근처 카페에서 바로 보자.' },
  { sender: '민지', text: '그래 그럼 스타벅스 판교알파돔타워점에서 보자.' },
  { sender: '윤정', text: '좋아.' },
]);

export const DEMO_REFERENCE_DATE = '2026-12-11';
export const DEMO_DATE = '2026-12-12';

export const DEMO_PLAN = {
  agreement_status: '확정', can_plan: true, date: DEMO_DATE, time: '19:00',
  place: '스타벅스 판교알파돔타워점', route_status: '조회 성공', travel_minutes: 23,
  early_arrival_minutes: 5, departure_time: '18:32', departure_day_offset: 0,
  route_options: [
    {
      travel_minutes: 23, fare_won: 1550, summary: '대중교통(지하철) · 죽전 → 판교',
      steps: [
        { mode: 'walk', line: '', from: '', to: '', minutes: 1 },
        { mode: 'subway', line: '수도권 수인.분당선', from: '죽전', to: '이매', minutes: 15 },
        { mode: 'walk', line: '', from: '', to: '', minutes: 2 },
        { mode: 'subway', line: '수도권 경강선', from: '이매', to: '판교', minutes: 3 },
        { mode: 'walk', line: '', from: '', to: '', minutes: 1 },
      ],
    },
    {
      travel_minutes: 20, fare_won: 2550, summary: '대중교통(지하철) · 죽전 → 판교',
      steps: [
        { mode: 'walk', line: '', from: '', to: '', minutes: 1 },
        { mode: 'subway', line: '수도권 수인.분당선', from: '죽전', to: '정자', minutes: 8 },
        { mode: 'walk', line: '', from: '', to: '', minutes: 3 },
        { mode: 'subway', line: '수도권 신분당선', from: '정자', to: '판교', minutes: 3 },
        { mode: 'walk', line: '', from: '', to: '', minutes: 2 },
      ],
    },
  ],
};

export function isValidOrigin(origin) {
  return Boolean(origin && ['current_location', 'saved_origin'].includes(origin.source)
    && Number.isFinite(origin.longitude) && Math.abs(origin.longitude) <= 180
    && Number.isFinite(origin.latitude) && Math.abs(origin.latitude) <= 90);
}

export function createTranscript(messages, referenceDate) {
  return `기준일: ${referenceDate} (한국 시간)\n\n${messages.map(({ sender, text }) => `${sender}: ${text}`).join('\n')}`;
}

const planChange = /(?:약속|일정|모임|시간|날짜|장소)(?:을|를|은|는|이|가)?\s*(?:취소|변경|바꾸|바꿔|미루|미뤄|당기|당겨|옮기|옮겨|확정|그대로)|(?:^|\s)(?:보자|볼까|뵙죠|뵐까요|만나자|만날까|만나요|모이자)(?:$|\s|고|는)|못\s*(?:갈|가)|참석\s*(?:못|불가)/u;
const travelUpdate = /(?:도착|출발)\s*(?:했|할|해|하기|한다|예정|직전|중|전|$)|(?:가는|이동)\s*(?:중|길)|가고\s*있|타고\s*(?:있|갈)|늦을\s*(?:것|거)|ETA|도착\s*예상/iu;
const planMove = /(?:바꾸자|바꿀까|바꿔|미루자|미룰까|미뤄|당기자|당길까|당겨|옮기자|옮길까|옮겨|취소하자|취소할까)/u;
const transportChoice = /(?:택시|버스|지하철|대중교통|자차)(?:를|로|으로)\s*(?:바꾸|바꿀|바꿔)/u;
const planDateOrTime = /오늘|내일|모레|(?:이번|다음)\s*주|[월화수목금토일]요일|\d{1,2}\s*월|\d{1,2}\s*일(?:에|날|\s|$)|\b(?:\d{4}[-./])?\d{1,2}[-./]\d{1,2}\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b|(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시(?!간)/u;
const planReply = /^(?:(?:그래|응|아니)\s*[,，]?\s*)?(?:그래|좋아(?:요)?|좋습니다|응|넵|네|오케이|ok|콜|확정|맞아(?:요)?|아니야|아니요|안\s*돼(?:요)?|안\s*됩니다|어려워(?:요)?)$|^(?:그래|응)\s*[,，]?\s*그럼(?:\s|$)/iu;
const placeReply = /^(?:\S.{0,44})?(?:역|정류장|타워점|카페|광장)(?:\s*(?:앞|근처|입구|\d+\s*번\s*출구))?$/u;

export function mayChangeAppointment(text) {
  if (typeof text !== 'string') return false;
  return text.normalize('NFC').split(/[\n!?…]+|\.(?=\s|$)/u).some((part) => {
    const message = part.trim();
    if (!message) return false;
    if (planChange.test(message)) return true;
    if (travelUpdate.test(message) || transportChoice.test(message)) return false;
    if (planMove.test(message)) return true;
    return planDateOrTime.test(message) || planReply.test(message) || placeReply.test(message);
  });
}

export function getMeridiemChoices(question) {
  if (typeof question !== 'string' || !question.trim()) return [];
  const periods = ['오전', '오후'];
  const clockPattern = /(?<!\d)(?:1[0-2]|0?[1-9]|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열두|열한|열)\s*시(?!간)(?:\s*(?:[0-5]?\d\s*분|반))?/u;
  const clock = question.match(clockPattern)?.[0];
  const confirmsOneTime = new RegExp(`(?:오전|오후)\\s*${clockPattern.source}(?:가|이)?\\s*(?:맞나요|인가요)`, 'u');
  if (!periods.every((period) => question.includes(period)) && !confirmsOneTime.test(question)) return [];

  return periods.map((period) => {
    const matchingClock = question.match(new RegExp(`${period}\\s*(${clockPattern.source})`, 'u'))?.[1] ?? clock;
    const label = matchingClock?.replace(/\s+(?=시|분)/g, '').replace(/\s+/g, ' ');
    return label ? `${period} ${label}` : period;
  });
}

export function createAgentInput(transcript, origin, includeTaxi = false) {
  if (typeof transcript !== 'string' || !transcript.trim() || !isValidOrigin(origin)) {
    throw new TypeError('약속 대화와 유효한 출발지가 필요해요.');
  }
  const { source, longitude, latitude } = origin;
  const header = { source, longitude, latitude };
  if (includeTaxi === true) header.include_taxi = true;
  return `MEETCUE_ORIGIN ${JSON.stringify(header)}\n${transcript}`;
}

export function getCurrentOrigin(geolocation) {
  if (!geolocation) return Promise.reject(new Error('이 환경에서 브라우저 위치를 사용할 수 없어요.'));
  return new Promise((resolve, reject) => {
    geolocation.getCurrentPosition(({ coords }) => {
      const origin = {
        label: '현재 위치',
        source: 'current_location',
        longitude: coords.longitude,
        latitude: coords.latitude,
        accuracy: coords.accuracy,
      };
      if (isValidOrigin(origin)) resolve(origin);
      else reject(new Error('유효한 위치를 확인하지 못했어요.'));
    }, (error) => {
      const message = {
        1: '위치 권한이 허용되지 않았어요.',
        2: '기기의 현재 위치를 확인할 수 없어요.',
        3: '현재 위치를 가져오는 데 시간이 초과됐어요.',
      }[error.code];
      reject(new Error(message || '현재 위치를 가져오지 못했어요.'));
    }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 0 });
  });
}

const minute = 60000;
const koreanClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function parseKoreanTime(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  const timestamp = Date.parse(`${date}T${time}:00+09:00`);
  if (!Number.isFinite(timestamp) || koreanClock.format(timestamp) !== `${date} ${time}`) return NaN;
  return timestamp;
}

export function formatKoreanTime(timestamp, referenceDate) {
  const [date, time] = koreanClock.format(Math.ceil(timestamp / minute) * minute).split(' ');
  return date === referenceDate ? time : `${date} ${time}`;
}

export function getDepartureTimestamp(plan) {
  const offset = plan.departure_day_offset ?? 0;
  if (!Number.isSafeInteger(offset)) return NaN;
  const timestamp = parseKoreanTime(plan.date, plan.departure_time) + offset * 24 * 60 * minute;
  return new Date(timestamp).getTime();
}

export function findPlannedTransitOption(plan) {
  if (!Number.isFinite(plan.travel_minutes) || plan.travel_minutes <= 0 || !Array.isArray(plan.route_options)) return null;
  return plan.route_options.find((option) => option?.travel_minutes === plan.travel_minutes) ?? null;
}

const transitModes = { subway: '지하철', bus: '버스', walk: '도보' };

export function describeTransitSteps(steps) {
  if (!Array.isArray(steps)) return [];
  const readLabel = (value) => typeof value === 'string' ? value.trim() : '';
  return steps.flatMap((step) => {
    if (typeof step?.mode !== 'string' || !Object.hasOwn(transitModes, step.mode)) return [];
    const mode = transitModes[step.mode];
    const onFoot = step.mode === 'walk';
    const line = onFoot ? '' : readLabel(step.line);
    const from = readLabel(step.from);
    const to = readLabel(step.to);
    const duration = Number.isFinite(step.minutes) && step.minutes >= 0 ? `${step.minutes}분` : '';
    const title = [[mode, line].filter(Boolean).join(' '), duration].filter(Boolean).join(' · ');
    const departure = from && `${from} ${onFoot ? '출발' : '승차'}`;
    const arrival = to && `${to} ${onFoot ? '도착' : '하차'}`;
    const stations = [departure, arrival].filter(Boolean).join(' → ');
    return [{ title, stations }];
  });
}

export function forecastTaxi(option, meetingDate, meetingTime, checkedAt) {
  if (!Number.isFinite(checkedAt) || !Number.isSafeInteger(option?.driving_seconds) || option.driving_seconds <= 0
      || !Number.isSafeInteger(option.fare_won) || option.fare_won < 0
      || !Number.isSafeInteger(option.pickup_wait_minutes) || option.pickup_wait_minutes < 0) return null;

  const deadline = parseKoreanTime(meetingDate, meetingTime);
  const drivingMinutes = Math.ceil(option.driving_seconds / 60);
  const arrival = checkedAt + option.driving_seconds * 1000 + option.pickup_wait_minutes * minute;
  if (!Number.isFinite(deadline) || !Number.isFinite(new Date(arrival).getTime())) return null;

  return {
    arrival,
    drivingMinutes,
    fareWon: option.fare_won,
    pickupWaitMinutes: option.pickup_wait_minutes,
    lateMinutes: Math.max(0, Math.ceil((arrival - deadline) / minute)),
  };
}

export function compareDeparture(original, latest, checkedAt) {
  const deadline = parseKoreanTime(original.date, original.time);
  if (!Number.isFinite(deadline) || !Number.isFinite(checkedAt)) return { status: 'invalid_time' };
  if (latest.can_plan === false || (typeof latest.clarification === 'string' && latest.clarification.trim())) {
    return { status: 'clarification', message: latest.clarification };
  }

  const placeKey = (place) => typeof place === 'string' ? place.normalize('NFC').replace(/\s+/g, '') : '';
  if (original.date !== latest.date || original.time !== latest.time
      || !placeKey(original.place) || placeKey(original.place) !== placeKey(latest.place)) {
    return { status: 'changed_appointment' };
  }
  if (latest.route_status !== '조회 성공') return { status: 'no_route', message: latest.route_status };

  const hasBuffer = Number.isSafeInteger(original.early_arrival_minutes) && original.early_arrival_minutes >= 0;
  const preferredArrival = hasBuffer ? deadline - original.early_arrival_minutes * minute : null;
  const validTravel = (option) => Number.isSafeInteger(option?.travel_minutes) && option.travel_minutes > 0
    && Number.isFinite(new Date(checkedAt + option.travel_minutes * minute).getTime());
  const options = Array.isArray(latest.route_options) ? latest.route_options.filter(validTravel) : [];
  if (!options.length && validTravel(latest)) options.push({ travel_minutes: latest.travel_minutes });
  if (!options.length) return { status: 'no_route' };

  const routes = options.map((option) => {
    const arrival = checkedAt + option.travel_minutes * minute;
    return {
      ...option, arrival,
      lateMinutes: Math.max(0, Math.ceil((arrival - deadline) / minute)),
      meetsBuffer: preferredArrival !== null && arrival <= preferredArrival,
    };
  });
  const recommended = routes[0].lateMinutes === 0 ? routes[0]
    : routes.reduce((fastest, route) => route.arrival < fastest.arrival ? route : fastest);
  return { status: 'available', routes, recommended, preferredArrival };
}

export function evaluateOverdueDeparture(original, latest, checkedAt, includeTaxi = false) {
  if (!original || !Number.isFinite(checkedAt)) return { status: 'invalid_time' };
  const deadline = parseKoreanTime(original.date, original.time);
  const departureAt = getDepartureTimestamp(original);
  if (!Number.isFinite(deadline) || !Number.isFinite(departureAt) || departureAt > deadline) {
    return { status: 'invalid_time' };
  }
  if (checkedAt <= departureAt) return { status: 'not_due', departureAt, deadline };
  if (!latest) return { status: 'no_route' };

  const comparison = compareDeparture(original, latest, checkedAt);
  if (comparison.status !== 'available') return comparison;

  const fastest = comparison.routes.reduce((best, route) => route.arrival < best.arrival ? route : best);
  const transit = { ...fastest, mode: 'transit' };
  const quote = includeTaxi === true ? forecastTaxi(latest.taxi_option, original.date, original.time, checkedAt) : null;
  const taxi = quote && quote.arrival < transit.arrival ? { ...quote, mode: 'taxi' } : null;
  return { status: 'available', transit, taxi, route: taxi ?? transit, departureAt, deadline };
}
