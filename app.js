import {
  compareDeparture, createAgentInput, createTranscript, DEMO_DATE, DEMO_MESSAGES, DEMO_ORIGIN, DEMO_PLAN, DEMO_REFERENCE_DATE,
  describeTransitSteps, findPlannedTransitOption, forecastTaxi, formatKoreanTime, getCurrentOrigin,
  getDepartureTimestamp, isValidOrigin, mayChangeAppointment, parseKoreanTime,
} from './meetcue.js?v=plan-reliability-1';

const storedOriginKey = 'meetcue.saved-origin';
const demoTranscript = createTranscript(DEMO_MESSAGES, DEMO_REFERENCE_DATE);
const kstDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const meetingDateLabel = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
});
const scheduleUrl = 'https://m.map.kakao.com/scheme/open?page=routeSearch';
const messages = [...DEMO_MESSAGES];
const sessionId = crypto.randomUUID();
let savedOrigin = null;
let selectedOrigin = savedOrigin ?? DEMO_ORIGIN;
let live = false;
let webModeKnown = false;
let locating = false;
let revision = 0;
let activePlan = null;
let pendingReview = null;
let pendingLateDraft = '';
let reminderAt = null;
let reminderTimer = null;

const elements = Object.fromEntries([
  'mode', 'messages', 'message-form', 'message', 'sender', 'reset-example', 'chat-plan-notice', 'origin-name', 'origin-detail', 'locate',
  'demo-origin', 'saved-origin', 'save-origin', 'forget-origin', 'location-status', 'plan-button',
  'result', 'reminder', 'reminder-toggle', 'reminder-feedback',
  'recheck', 'recheck-availability', 'recheck-current', 'recheck-saved', 'recheck-taxi-label', 'recheck-taxi', 'recheck-demo',
  'recheck-time', 'recheck-replay', 'recheck-feedback', 'recheck-result', 'copy-area', 'copy', 'copy-status',
  'mobile-plan', 'mobile-plan-toggle', 'mobile-plan-departure', 'mobile-plan-meeting', 'mobile-plan-details',
].map((id) => [id, document.getElementById(id)]));
const workspace = document.querySelector('.workspace');
const departurePanel = workspace.querySelector('.departure');
const mobilePlanToggle = elements['mobile-plan-toggle'];
const mobilePlanDetails = elements['mobile-plan-details'];
const mobileLayout = window.matchMedia('(max-width: 720px)');

function readSavedOrigin() {
  try {
    const value = JSON.parse(localStorage.getItem(storedOriginKey));
    return value?.source === 'saved_origin' && isValidOrigin(value) ? { ...value, label: '저장한 출발지' } : null;
  } catch {
    return null;
  }
}

function addText(parent, className, text, tag = 'p') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

function appendMessage({ sender, text }) {
  const item = document.createElement('div');
  item.className = sender === '윤정' ? 'message own' : 'message';
  item.dataset.avatar = sender.slice(0, 1);
  addText(item, 'message-name', sender);
  addText(item, 'bubble', text);
  elements.messages.append(item);
  elements.messages.scrollTop = elements.messages.scrollHeight;
}

function currentTranscript() {
  const datedMessages = messages.map((message) => {
    if (!message.sentDate || message.sentDate === DEMO_REFERENCE_DATE) return message;
    return { ...message, text: `[작성일: ${message.sentDate} (한국 시간)] ${message.text}` };
  });
  return createTranscript(datedMessages, DEMO_REFERENCE_DATE);
}

function isDemoScenario(transcript, origin) {
  return origin === DEMO_ORIGIN && (transcript === demoTranscript
    || (transcript.startsWith(`${demoTranscript}\n`) && transcript === currentTranscript()
      && messages.slice(DEMO_MESSAGES.length).every(({ text }) => !mayChangeAppointment(text))));
}

function formatMeeting(plan) {
  const day = parseKoreanTime(plan.date, '00:00');
  return `${Number.isFinite(day) ? `${meetingDateLabel.format(day)} ` : ''}${plan.time} 약속`;
}

function updateMobilePlan(plan) {
  if (!plan && webModeKnown && !live && isDemoScenario(currentTranscript(), selectedOrigin)) plan = DEMO_PLAN;
  const departure = elements['mobile-plan-departure'];
  const meeting = elements['mobile-plan-meeting'];
  if (plan?.route_status === '조회 성공' && plan.departure_time && plan.time) {
    const previousDay = plan.departure_day_offset === -1 ? '전날 ' : '';
    departure.textContent = `${previousDay}${plan.departure_time} 출발`;
    meeting.textContent = formatMeeting(plan);
    meeting.hidden = false;
  } else {
    departure.textContent = '출발 계획 보기';
    meeting.textContent = '';
    meeting.hidden = true;
  }
}

function setMobilePlanExpanded(expanded) {
  mobilePlanToggle.setAttribute('aria-expanded', String(expanded));
  mobilePlanDetails.inert = !expanded;
}

function resetPlan() {
  revision += 1;
  activePlan = null;
  pendingReview = null;
  elements['chat-plan-notice'].textContent = '';
  elements.result.hidden = true;
  elements.result.replaceChildren();
  clearReminder();
  elements.reminder.hidden = true;
  elements.recheck.hidden = true;
  elements['recheck-taxi'].checked = false;
  elements['recheck-result'].hidden = true;
  elements['recheck-result'].replaceChildren();
  elements['recheck-feedback'].textContent = '';
  elements['copy-status'].textContent = '';
  setPlanBusy(false);
  updateMobilePlan();
}

function setPlanBusy(busy) {
  elements['plan-button'].disabled = busy;
  elements['plan-button'].textContent = busy ? '출발 계획 확인 중…' : '출발 계획 보기';
}

function clearReminder() {
  clearTimeout(reminderTimer);
  reminderAt = null;
  reminderTimer = null;
  elements['reminder-toggle'].hidden = false;
  elements['reminder-toggle'].textContent = '이 화면에서 출발 알림 켜기';
  elements['reminder-feedback'].textContent = '';
}

function checkReminder() {
  if (reminderAt === null) return;
  clearTimeout(reminderTimer);
  reminderTimer = null;
  const remaining = reminderAt - Date.now();
  if (remaining > 0) {
    reminderTimer = setTimeout(checkReminder, Math.min(remaining, 2147483647));
  } else if (document.visibilityState === 'visible') {
    clearReminder();
    elements['reminder-toggle'].hidden = true;
    elements['chat-plan-notice'].textContent = remaining < -60000 ? '권장 출발 시각이 지났어요. 지금 출발하면 제시간에 갈 수 있는지 확인해 보세요.'
      : '권장 출발 시각이 됐어요. 지금 출발 계획을 확인해 보세요.';
  }
}

function startReminder(timestamp) {
  reminderAt = timestamp;
  elements['reminder-toggle'].textContent = '출발 알림 끄기';
  elements['reminder-feedback'].textContent = '이 화면을 보고 있을 때 출발 시각을 알려드려요.';
  checkReminder();
}

function updateOrigin() {
  elements['origin-name'].textContent = selectedOrigin.label;
  elements['origin-detail'].textContent = selectedOrigin === DEMO_ORIGIN ? '수인분당선 · 예시 출발지'
    : selectedOrigin.source === 'current_location'
      ? (Number.isFinite(selectedOrigin.accuracy) ? `기기 위치 · 정확도 약 ${Math.round(selectedOrigin.accuracy)}m` : '기기에서 받은 위치')
      : '이 브라우저에 저장한 위치';
  elements['saved-origin'].hidden = !savedOrigin || selectedOrigin === savedOrigin;
  elements['demo-origin'].hidden = selectedOrigin === DEMO_ORIGIN;
  elements['save-origin'].hidden = selectedOrigin.source !== 'current_location';
  elements['forget-origin'].hidden = !savedOrigin;
  elements['recheck-saved'].hidden = activePlan?.mode !== 'live' || !savedOrigin;
}

function selectOrigin(origin, feedback = '') {
  selectedOrigin = origin;
  elements['location-status'].textContent = feedback;
  updateOrigin();
  resetPlan();
}

function renderTransitDetails(parent, route) {
  const steps = describeTransitSteps(route?.steps);
  if (!steps.length) {
    if (typeof route?.summary === 'string' && route.summary.trim()) addText(parent, 'route-summary', route.summary, 'small');
    return;
  }

  const list = addText(parent, 'route-steps', '', 'ol');
  for (const step of steps) {
    const row = addText(list, '', '', 'li');
    addText(row, 'route-step-title', step.title, 'strong');
    if (step.stations) addText(row, '', step.stations, 'small');
  }
}

function addScheduleReference(parent) {
  const reference = addText(parent, 'schedule-reference', '', 'div');
  addText(reference, '', '경로 소요 시간으로 계산한 예상이에요. 실제 시간표와 막차는 직접 확인해 주세요.');
  const link = addText(reference, '', '카카오맵에서 운행·막차 확인', 'a');
  link.href = scheduleUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
}

function isCancelledPlan(plan) {
  return plan.agreement_status === '취소' || plan.route_status === '약속 취소';
}

function renderPlan(plan, mode) {
  const result = elements.result;
  result.replaceChildren();
  result.hidden = false;
  const hasRoute = Boolean(plan.can_plan !== false && plan.departure_time && plan.route_status === '조회 성공');
  updateMobilePlan(plan);
  addText(result, 'result-label', mode === 'preview' ? '가상 데이터로 만든 출발 계획' : '운영 Endpoint 조회 결과');
  if (isCancelledPlan(plan)) {
    addText(result, '', '약속 취소', 'h3');
    if (plan.clarification) addText(result, '', plan.clarification);
  } else if (hasRoute) {
    const previousDay = plan.departure_day_offset === -1 ? '전날 ' : '';
    addText(result, '', `권장 출발 ${previousDay}${plan.departure_time}`, 'h3');
    addText(result, '', `${plan.place} · ${formatMeeting(plan)}`);
    addText(result, '', `대중교통 ${plan.travel_minutes}분 · 도착 여유 ${plan.early_arrival_minutes}분`);
    renderTransitDetails(result, findPlannedTransitOption(plan));
    addScheduleReference(result);

  } else {
    addText(result, '', plan.clarification || plan.route_status || '약속 시간과 장소를 확인해 주세요.');
  }
  const candidateNames = Array.isArray(plan.place_candidates)
    ? plan.place_candidates.filter((place) => typeof place?.name === 'string' && place.name.trim())
    : [];
  if (candidateNames.length) {
    const list = addText(result, 'route-options', '', 'ul');
    for (const { name, address } of candidateNames) {
      const row = addText(list, '', '', 'li');
      addText(row, '', name, 'strong');
      if (typeof address === 'string' && address.trim()) addText(row, '', address, 'small');
    }
  }
}

async function requestPlan(transcript, origin) {
  if (isDemoScenario(transcript, origin)) return { mode: "preview", plan: DEMO_PLAN };
  throw new Error("이 시연은 기본 예시 대화로 진행해요. 예시 다시 시작을 눌러 다시 체험해 주세요.");
}

function setRecheckBusy(busy) {
  for (const id of ['recheck-current', 'recheck-saved', 'recheck-taxi', 'recheck-time', 'recheck-replay']) elements[id].disabled = busy;
}

function showRecheck() {
  const actualLookup = activePlan.mode === 'live';
  elements.recheck.hidden = false;
  elements['recheck-availability'].hidden = actualLookup;
  elements['recheck-current'].hidden = !actualLookup;
  elements['recheck-saved'].hidden = !actualLookup || !savedOrigin;
  elements['recheck-taxi-label'].hidden = !actualLookup && !activePlan.plan.taxi_option;
  elements['recheck-demo'].hidden = !isDemoScenario(activePlan.transcript, activePlan.origin);
  setRecheckBusy(false);
}

function applyPlan(data, transcript, origin) {
  renderPlan(data.plan, data.mode);
  if (data.plan.can_plan === false || isCancelledPlan(data.plan) || !data.plan.departure_time
      || data.plan.route_status !== '조회 성공' || !Number.isFinite(parseKoreanTime(data.plan.date, data.plan.time))) return;

  activePlan = { ...data, transcript, origin };
  elements.reminder.hidden = data.mode !== 'live' || !Number.isFinite(getDepartureTimestamp(data.plan));
  showRecheck();
}

function sameAppointment(plan, previous) {
  const placeKey = (place) => typeof place === 'string' ? place.normalize('NFC').replace(/\s+/g, '') : '';
  return plan.can_plan !== false && !isCancelledPlan(plan) && !plan.clarification
    && plan.date === previous.date && plan.time === previous.time
    && placeKey(plan.place) && placeKey(plan.place) === placeKey(previous.place);
}

async function loadPlan(transcript, origin, previous = null) {
  const requestRevision = revision;
  pendingReview = previous;
  setPlanBusy(true);
  try {
    const response = await requestPlan(transcript, origin);
    if (requestRevision !== revision) return;
    const data = response.mode === 'preview' && isDemoScenario(currentTranscript(), origin)
      ? { mode: 'preview', plan: DEMO_PLAN } : response;
    const confirmedUnchanged = previous && sameAppointment(data.plan, previous.context.plan);
    applyPlan(confirmedUnchanged ? previous.context : data, currentTranscript(), origin);
    if (confirmedUnchanged) {
      elements['chat-plan-notice'].textContent = previous.notice;
      if (previous.reminderAt !== null) startReminder(previous.reminderAt);
    } else if (isCancelledPlan(data.plan)) {
      elements['chat-plan-notice'].textContent = '약속이 취소됐어요. 출발 계획을 해제했어요.';
    } else if (previous) {
      elements['chat-plan-notice'].textContent = activePlan ? '약속이 바뀌어 새 출발 계획을 만들었어요.'
        : '확인할 약속 정보가 있어요. 출발 계획에서 확인해 주세요.';
    }
  } catch (error) {
    if (requestRevision !== revision) return;
    elements.result.textContent = error.message;
    elements.result.hidden = false;
    if (previous) elements['chat-plan-notice'].textContent = '약속 변경을 확인하지 못했어요. 출발 계획을 다시 확인해 주세요.';
  } finally {
    if (requestRevision === revision) {
      pendingReview = null;
      setPlanBusy(false);
    }
  }
}

function checkPlanAfterMessage(text) {
  if (!mayChangeAppointment(text)) {
    if (activePlan) activePlan.transcript = currentTranscript();
    updateMobilePlan(activePlan?.plan);
    return;
  }

  const previous = pendingReview ?? (activePlan ? {
    context: activePlan, reminderAt, notice: elements['chat-plan-notice'].textContent,
  } : null);
  resetPlan();
  if (previous?.context.mode === 'live') {
    elements['chat-plan-notice'].textContent = '새 메시지로 약속이 바뀌었는지 확인 중이에요.';
    void loadPlan(currentTranscript(), previous.context.origin, previous);
  } else if (webModeKnown && !live) {
    elements['chat-plan-notice'].textContent = '예시의 약속 정보가 달라질 수 있어요. 예시 다시 시작을 눌러 다시 체험해 주세요.';
  }
}

function renderTaxiOption(result, original, option, checkedAt, mode) {
  const panel = addText(result, 'taxi-option', '', 'section');
  addText(panel, '', mode === 'preview' ? '택시 대안 · 시연 예시' : '택시 대안', 'h4');
  const taxi = forecastTaxi(option, original.date, original.time, checkedAt);
  if (!taxi) {
    addText(panel, 'feedback', '택시 예상 시간과 요금을 확인하지 못했어요.');
    return;
  }

  const arrival = formatKoreanTime(taxi.arrival, original.date);
  const fare = taxi.fareWon.toLocaleString('ko-KR');
  addText(panel, '', `${arrival} 도착 예상 · 예상 요금 ${fare}원`);
  const timing = taxi.lateMinutes ? `약속보다 ${taxi.lateMinutes}분 늦을 것으로 예상돼요.` : '약속 시간 내 도착이 예상돼요.';
  addText(panel, 'feedback', `운행 ${taxi.drivingMinutes}분 · 승차 대기 ${taxi.pickupWaitMinutes}분 가정. ${timing}`);
  addLateDraftButton(panel, '택시', taxi, original.date);
}

function addLateDraftButton(parent, mode, route, meetingDate, label = mode) {
  if (!route.lateMinutes) return;
  const eta = formatKoreanTime(route.arrival, meetingDate);
  const transport = mode === '택시' ? '택시로' : '대중교통으로';
  const draft = `미안해, ${transport} 지금 출발하면 ${eta}쯤 도착할 것 같아. 약속 시간보다 약 ${route.lateMinutes}분 늦을 것 같아.`;
  const notify = addText(parent, 'outline-button late-action', `${mode} 지각 알리기`, 'button');
  notify.type = 'button';
  notify.setAttribute('aria-label', `${label} 지각 알리기 · 예상 ${eta} 도착`);
  notify.addEventListener('click', () => {
    const input = elements.message;
    let current = input.value.trimEnd();
    if (pendingLateDraft && current.endsWith(pendingLateDraft)) current = current.slice(0, -pendingLateDraft.length).trimEnd();
    const next = [current, draft].filter(Boolean).join(' ');
    if (input.maxLength >= 0 && next.length > input.maxLength) {
      elements['recheck-feedback'].textContent = '입력 중인 메시지가 길어요. 문구를 줄인 뒤 다시 눌러 주세요.';
      return;
    }
    pendingLateDraft = draft;
    elements.sender.value = '윤정';
    setMobilePlanExpanded(false);
    input.value = next;
    input.focus();
    input.setSelectionRange(next.length, next.length);
    elements['recheck-feedback'].textContent = '';
  });
}

function renderRecheck(context, latest, origin, checkedAt, replay, includeTaxi) {
  const result = elements['recheck-result'];
  result.replaceChildren();
  result.hidden = false;
  const comparison = compareDeparture(context.plan, latest.plan, checkedAt);
  if (comparison.status !== 'available') {
    const messages = {
      invalid_time: '약속 날짜와 확인 시각을 읽을 수 없어요.',
      clarification: '약속 시간과 장소를 다시 확인해 주세요.',
      changed_appointment: '다시 확인한 약속의 시간 또는 장소가 기존 계획과 달라요. 대화를 확인해 주세요.',
      no_route: '조회된 경로의 도착 시각을 계산할 수 없어요.',
    };
    addText(result, '', comparison.message || messages[comparison.status]);
    if (comparison.status === 'no_route' && includeTaxi) renderTaxiOption(result, context.plan, latest.plan.taxi_option, checkedAt, latest.mode);
    return;
  }

  const { routes, recommended, preferredArrival } = comparison;
  const clock = (timestamp) => formatKoreanTime(timestamp, context.plan.date);
  const time = clock(Math.floor(checkedAt / 60000) * 60000);
  const source = latest.mode === 'preview' ? '가상 경로 예시' : replay ? '직전 운영 조회 결과' : '운영 경로 조회';
  addText(result, 'feedback', `${origin.label} · ${replay ? '시연 ' : '조회 '}${time} 기준 · ${source}`);
  const headline = recommended.lateMinutes > 0 ? `조회된 대중교통으로는 최소 ${recommended.lateMinutes}분 지각 예상`
    : recommended.meetsBuffer ? '대중교통으로 도착 여유를 지킬 수 있어요' : '대중교통으로 약속 시간까지 도착할 수 있어요';
  addText(result, '', headline, 'h4');
  if (preferredArrival !== null && !recommended.meetsBuffer && !recommended.lateMinutes) {
    addText(result, 'feedback', `${clock(preferredArrival)} 도착 목표를 넘기지만, ${context.plan.time} 약속 시간에는 맞아요.`);
  }

  const list = addText(result, 'route-options', '', 'ul');
  for (const [index, route] of routes.entries()) {
    const row = addText(list, route === recommended ? 'recommended' : '', '', 'li');
    const cost = Number.isSafeInteger(route.fare_won) && route.fare_won >= 0 ? ` · ${route.fare_won.toLocaleString('ko-KR')}원` : '';
    addText(row, '', `${route === recommended ? '추천 · ' : ''}${clock(route.arrival)} 도착 예상 · ${route.travel_minutes}분${cost}`, 'strong');
    renderTransitDetails(row, route);
    if (route.lateMinutes) addText(row, '', `${route.lateMinutes}분 지각 예상`, 'small');
    addLateDraftButton(row, '대중교통', route, context.plan.date, `대중교통 ${index + 1}번 경로`);
  }
  addScheduleReference(result);

  if (includeTaxi) renderTaxiOption(result, context.plan, latest.plan.taxi_option, checkedAt, latest.mode);
}

async function recheck(getOrigin, replayTime = null) {
  const context = activePlan;
  if (!context) return;
  const taxiSelected = elements['recheck-taxi'].checked;
  const includeTaxi = replayTime === null && context.mode === 'live' && taxiSelected;
  setRecheckBusy(true);
  elements['recheck-result'].hidden = true;
  elements['recheck-feedback'].textContent = '도착 가능성을 확인 중이에요…';
  try {
    const origin = await getOrigin();
    if (activePlan !== context) return;
    const latest = replayTime === null ? await requestPlan(context.transcript, origin, includeTaxi) : context;
    if (activePlan !== context) return;
    const checkedAt = replayTime !== null ? parseKoreanTime(DEMO_DATE, replayTime) : Date.now();
    elements['recheck-feedback'].textContent = '';
    const showTaxi = latest.mode === 'live' ? includeTaxi
      : replayTime !== null && taxiSelected && Boolean(latest.plan.taxi_option);
    renderRecheck(context, latest, origin, checkedAt, replayTime !== null, showTaxi);
    if (!mobilePlanDetails.inert) elements['recheck-result'].firstElementChild?.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (activePlan === context) elements['recheck-feedback'].textContent = error.message;
  } finally {
    if (activePlan === context) setRecheckBusy(false);
  }
}

for (const message of messages) appendMessage(message);
updateOrigin();

mobilePlanToggle.addEventListener('click', () => {
  setMobilePlanExpanded(mobilePlanDetails.inert);
});

elements['mobile-plan'].addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented || mobilePlanDetails.inert) return;
  setMobilePlanExpanded(false);
  mobilePlanToggle.focus();
});

function placeDeparturePanel({ matches }) {
  setMobilePlanExpanded(false);
  const container = matches ? mobilePlanDetails : workspace;
  if (departurePanel.parentElement !== container) container.append(departurePanel);
}

placeDeparturePanel(mobileLayout);
mobileLayout.addEventListener('change', placeDeparturePanel);

elements['message-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  const text = elements.message.value.trim();
  if (!text) return;
  const message = { sender: elements.sender.value, text, sentDate: kstDate.format(new Date()) };
  messages.push(message);
  appendMessage(message);
  elements.message.value = '';
  pendingLateDraft = '';
  checkPlanAfterMessage(text);
  elements.message.focus();
});

elements['reset-example'].addEventListener('click', () => {
  messages.splice(0, messages.length, ...DEMO_MESSAGES);
  elements.messages.replaceChildren();
  for (const message of messages) appendMessage(message);
  elements.message.value = '';
  elements.sender.value = '윤정';
  pendingLateDraft = '';
  selectOrigin(DEMO_ORIGIN);
  setMobilePlanExpanded(false);
});

elements.locate.addEventListener('click', async () => {
  if (locating) return;
  locating = true;
  const startRevision = revision;
  elements.locate.disabled = true;
  elements.locate.textContent = '위치 확인 중…';
  elements['location-status'].textContent = '';
  try {
    const origin = await getCurrentOrigin(navigator.geolocation);
    if (startRevision === revision) selectOrigin(origin, '현재 위치를 출발지로 선택했어요.');
  } catch (error) {
    if (startRevision === revision) {
      selectOrigin(savedOrigin ?? DEMO_ORIGIN, `${error.message} ${savedOrigin ? '저장한 출발지' : '죽전역 데모 출발지'}를 선택했어요.`);
    }
  } finally {
    locating = false;
    elements.locate.disabled = false;
    elements.locate.textContent = '현재 위치 사용';
  }
});

elements['demo-origin'].addEventListener('click', () => selectOrigin(DEMO_ORIGIN));
elements['saved-origin'].addEventListener('click', () => selectOrigin(savedOrigin));
elements['save-origin'].addEventListener('click', () => {
  if (selectedOrigin.source !== 'current_location') return;
  const { longitude, latitude } = selectedOrigin;
  const next = { source: 'saved_origin', label: '저장한 출발지', longitude, latitude };
  try {
    localStorage.setItem(storedOriginKey, JSON.stringify(next));
    savedOrigin = next;
    updateOrigin();
    elements['location-status'].textContent = '이 브라우저에 출발지를 저장했어요.';
  } catch {
    elements['location-status'].textContent = '브라우저에서 출발지를 저장할 수 없어요.';
  }
});

elements['forget-origin'].addEventListener('click', () => {
  try {
    localStorage.removeItem(storedOriginKey);
    if (selectedOrigin === savedOrigin) selectOrigin(DEMO_ORIGIN, '저장한 출발지를 삭제했어요.');
    else elements['location-status'].textContent = '저장한 출발지를 삭제했어요.';
    savedOrigin = null;
    updateOrigin();
  } catch {
    elements['location-status'].textContent = '브라우저에서 저장한 위치를 삭제할 수 없어요.';
  }
});

elements['plan-button'].addEventListener('click', () => {
  resetPlan();
  void loadPlan(currentTranscript(), selectedOrigin);
});

elements['reminder-toggle'].addEventListener('click', () => {
  if (activePlan?.mode !== 'live') return;
  if (reminderAt !== null) {
    clearReminder();
    elements['reminder-feedback'].textContent = '출발 알림을 껐어요.';
    return;
  }
  const timestamp = getDepartureTimestamp(activePlan.plan);
  if (!Number.isFinite(timestamp)) return;
  startReminder(timestamp);
});
document.addEventListener('visibilitychange', checkReminder);

elements['recheck-current'].addEventListener('click', () => recheck(() => getCurrentOrigin(navigator.geolocation)));
elements['recheck-saved'].addEventListener('click', () => recheck(() => savedOrigin));
elements['recheck-demo'].addEventListener('submit', (event) => {
  event.preventDefault();
  recheck(() => DEMO_ORIGIN, elements['recheck-time'].value);
});

elements.copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(createAgentInput(currentTranscript(), selectedOrigin));
    elements['copy-status'].textContent = '복사했어요. Playground 실행 입력에 붙여 넣을 수 있어요.';
  } catch {
    elements['copy-status'].textContent = '클립보드에 복사할 수 없어요. 브라우저 권한을 확인해 주세요.';
  }
});

function setWebMode(operating) {
  live = operating;
  webModeKnown = true;
  elements.mode.textContent = live ? '운영 모드' : '예시 시연';
  elements['copy-area'].hidden = live;
  elements['reset-example'].hidden = live;
  updateMobilePlan();
}

setWebMode(false);
elements['copy-area'].hidden = true;
