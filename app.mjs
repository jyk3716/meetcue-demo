import {
  createAgentInput, createTranscript, DEMO_MESSAGES, DEMO_ORIGIN, DEMO_PLAN, DEMO_REFERENCE_DATE,
  compareDeparture, describeTransitSteps, evaluateOverdueDeparture, findPlannedTransitOption, formatKoreanTime, getCurrentOrigin,
  getDepartureTimestamp, getMeridiemChoices, isValidOrigin, mayChangeAppointment, parseKoreanTime,
} from './meetcue.mjs';

const storedOriginKey = 'meetcue.saved-origin';
const storedPlanKey = 'meetcue.confirmed-plan.v1';
const storageGraceMs = 2 * 60 * 60 * 1000;
const maxStoredTranscriptLength = 24000;
const minuteMs = 60_000;
const timeStepMs = 5 * minuteMs;
const demoTranscript = createTranscript(DEMO_MESSAGES, DEMO_REFERENCE_DATE);
const timeCheckDate = '2026-12-19';
const timeCheckPlace = '광교중앙역 1번 출구';
const timeCheckMessages = [
  { sender: '하린', text: `12월 19일에 ${timeCheckPlace}에서 7시에 보자.` },
  { sender: '윤정', text: '좋아.' },
];
const timeCheckTranscript = createTranscript(timeCheckMessages, DEMO_REFERENCE_DATE);
const timeCheckRoute = {
  travel_minutes: 32,
  summary: '죽전역 → 광교중앙역 · 가상 경로',
  steps: [
    { mode: 'subway', line: '예시 A선', from: '죽전역', to: '예시 환승역', minutes: 15 },
    { mode: 'walk', line: '', from: '', to: '', minutes: 3 },
    { mode: 'subway', line: '예시 B선', from: '예시 환승역', to: '광교중앙역', minutes: 14 },
  ],
};
const kstDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const meetingDateLabel = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
});
const scheduleUrl = 'https://m.map.kakao.com/scheme/open?page=routeSearch';
const kakaoTaxiUrl = 'https://service.kakaomobility.com/launch/kakaot/';
const messages = [...DEMO_MESSAGES];
const checkedAppointments = new Set();
const sessionId = crypto.randomUUID();
let savedOrigin = readSavedOrigin();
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
let previewDepartureAt = null;
let restoredTranscript = '';
let privateBusy = false;
let pendingQuestion = null;
let confirmedTimeAnswer = '';
let confirmedPlaceAnswer = null;
let timeCheckExample = false;

const elements = Object.fromEntries([
  'mode', 'messages', 'message-form', 'message', 'sender', 'reset-example', 'chat-plan-notice', 'origin-name', 'origin-detail', 'locate',
  'chat-room-name', 'chat-room-toggle', 'chat-room-members', 'chat-room-list', 'pangyo-room-link', 'time-check-room-link',
  'chat-thread', 'restored-appointment', 'private-departure-message', 'plan-storage-note', 'composer-feedback', 'demo-time-control', 'demo-time',
  'demo-time-earlier', 'demo-time-later',
  'demo-origin', 'saved-origin', 'save-origin', 'forget-origin', 'location-status', 'plan-button',
  'result', 'reminder', 'reminder-toggle', 'reminder-feedback',
  'departure-preview', 'departure-preview-earlier', 'departure-preview-later', 'departure-preview-time',
  'departure-preview-arrival', 'departure-preview-source',
  'copy-area', 'copy', 'copy-status',
  'mobile-plan', 'mobile-plan-toggle', 'mobile-plan-departure', 'mobile-plan-meeting', 'mobile-plan-details',
].map((id) => [id, document.getElementById(id)]));
const transitCredit = document.querySelector('.transit-credit');
const mobilePlanToggle = elements['mobile-plan-toggle'];
const mobilePlanDetails = elements['mobile-plan-details'];
const roomToggle = elements['chat-room-toggle'];
const roomList = elements['chat-room-list'];
const departureMessage = elements['private-departure-message'];
const planMessage = document.createElement('section');
planMessage.className = departureMessage.className;
planMessage.setAttribute('aria-label', '나만 보는 MeetCue 약속 안내');
planMessage.setAttribute('aria-live', 'polite');
planMessage.hidden = true;
departureMessage.before(planMessage);

function readSavedOrigin() {
  try {
    const value = JSON.parse(localStorage.getItem(storedOriginKey));
    return value?.source === 'saved_origin' && isValidOrigin(value) ? { ...value, label: '저장한 출발지' } : null;
  } catch {
    return null;
  }
}

function storedPlanId(plan) {
  return JSON.stringify([plan.date, plan.time, plan.place, plan.departure_time, plan.departure_day_offset ?? 0]);
}

function appointmentId(plan) {
  return JSON.stringify([plan.date, plan.time, plan.place]);
}

function isRestorablePlan(plan) {
  const now = Date.now();
  return plan?.agreement_status === '확정' && plan.route_status === '조회 성공' && plan.can_plan === true
    && typeof plan.place === 'string' && Boolean(plan.place.trim()) && plan.place.length <= 255
    && Number.isFinite(getDepartureTimestamp(plan)) && now <= parseKoreanTime(plan.date, plan.time) + storageGraceMs;
}

function readStoredPlan() {
  try {
    const value = JSON.parse(localStorage.getItem(storedPlanKey));
    if (!value) return null;
    const valid = isRestorablePlan(value.plan) && isRestorableTranscript(value.transcript);
    if (!valid) localStorage.removeItem(storedPlanKey);
    return valid ? value : null;
  } catch {
    return null;
  }
}

function isRestorableTranscript(transcript) {
  return typeof transcript === 'string' && transcript.length <= maxStoredTranscriptLength
    && /^기준일: \d{4}-\d{2}-\d{2} \(한국 시간\)\n\n\S/u.test(transcript);
}

function forgetStoredPlan(context) {
  if (context?.mode !== 'live') return;
  try {
    const stored = readStoredPlan();
    if (stored && storedPlanId(stored.plan) === storedPlanId(context.plan)) localStorage.removeItem(storedPlanKey);
  } catch {
    // Storage may be unavailable in private browsing.
  }
}

function persistPlan(context) {
  if (context.mode !== 'live' || !isRestorablePlan(context.plan) || !isRestorableTranscript(context.transcript)) return;
  const { agreement_status, can_plan, route_status, date, time, place, departure_time, departure_day_offset,
    travel_minutes, early_arrival_minutes } = context.plan;
  try {
    localStorage.setItem(storedPlanKey, JSON.stringify({
      plan: { agreement_status, can_plan, route_status, date, time, place, departure_time, departure_day_offset,
        travel_minutes, early_arrival_minutes },
      originKind: context.originKind,
      transcript: currentGroupTranscript(),
      ...(confirmedTimeAnswer && { confirmedTimeAnswer }),
      ...(confirmedPlaceAnswer && { confirmedPlaceAnswer }),
    }));
  } catch {
    // The current visit still works without local storage.
  }
}

function addText(parent, className, text, tag = 'p') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

function scrollChatToEnd() {
  elements['chat-thread'].scrollTop = elements['chat-thread'].scrollHeight;
}

function appendMessage({ sender, text }) {
  const item = document.createElement('div');
  item.className = sender === '윤정' ? 'message own' : 'message';
  item.dataset.avatar = sender.slice(0, 1);
  addText(item, 'message-name', sender);
  addText(item, 'bubble', text);
  elements.messages.append(item);
  if (departureMessage.hidden && planMessage.hidden) scrollChatToEnd();
  else item.scrollIntoView({ block: 'nearest' });
}

function currentGroupTranscript() {
  const reference = restoredTranscript ? restoredTranscript.slice(5, 15) : DEMO_REFERENCE_DATE;
  const datedMessages = messages.map((message) => {
    if (!message.sentDate || message.sentDate === reference) return message;
    return { ...message, text: `[작성일: ${message.sentDate} (한국 시간)] ${message.text}` };
  });
  if (!restoredTranscript) return createTranscript(datedMessages, reference);
  if (!datedMessages.length) return restoredTranscript;
  return `${restoredTranscript.trimEnd()}\n${datedMessages.map(({ sender, text }) => `${sender}: ${text}`).join('\n')}`;
}

function withConfirmations(transcript, time, place) {
  const answers = [];
  if (time) {
    const note = time === '오전' || time === '오후' ? `${time}가 맞아요.` : `약속 시각은 ${time}가 맞아요.`;
    answers.push(`사용자 확인: ${note}`);
  }
  if (place) {
    answers.push(`사용자 확인: 약속 장소는 ${place.name}이 맞아요.`);
    if (place.address) answers.push(`선택한 후보 주소: ${place.address}`);
  }
  return answers.length ? `${transcript}\n\n[단톡방 밖에서 사용자가 확인한 답변]\n${answers.join('\n')}` : transcript;
}

function currentTranscript(answer = {}) {
  return withConfirmations(currentGroupTranscript(), answer.time ?? confirmedTimeAnswer, answer.place ?? confirmedPlaceAnswer);
}

function isDemoScenario(transcript, origin) {
  return !restoredTranscript && origin === DEMO_ORIGIN && (transcript === demoTranscript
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
  forgetStoredPlan(activePlan);
  activePlan = null;
  pendingReview = null;
  pendingQuestion = null;
  privateBusy = false;
  clearPrivateMessage(departureMessage);
  clearPrivateMessage(planMessage);
  elements['chat-plan-notice'].textContent = '';
  elements.result.hidden = true;
  elements.result.replaceChildren();
  updateDeparturePreview();
  clearReminder();
  elements.reminder.hidden = true;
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
  const scheduledAt = reminderAt;
  const remaining = scheduledAt - Date.now();
  if (remaining > 0) {
    reminderTimer = setTimeout(checkReminder, Math.min(remaining, 2147483647));
  } else if (document.visibilityState === 'visible') {
    clearReminder();
    elements['reminder-toggle'].hidden = true;
    if (remaining <= -minuteMs) void checkPrivateDeparture();
    else showDepartureReminder(activePlan, scheduledAt);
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
  elements['origin-detail'].textContent = selectedOrigin === DEMO_ORIGIN ? '수인분당선 · 데모 출발지'
    : selectedOrigin.source === 'current_location'
      ? (Number.isFinite(selectedOrigin.accuracy) ? `기기 위치 · 정확도 약 ${Math.round(selectedOrigin.accuracy)}m` : '재확인할 때 기기 위치를 받아요')
      : isValidOrigin(selectedOrigin) ? '이 브라우저에 저장한 위치' : '저장 위치를 사용할 수 없어요';
  elements['saved-origin'].hidden = !savedOrigin || selectedOrigin === savedOrigin;
  elements['demo-origin'].hidden = selectedOrigin === DEMO_ORIGIN;
  elements['save-origin'].hidden = selectedOrigin.source !== 'current_location' || !isValidOrigin(selectedOrigin);
  elements['forget-origin'].hidden = !savedOrigin;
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

function renderPlan(plan, mode, showQuestion = false) {
  const result = elements.result;
  result.replaceChildren();
  updateMobilePlan(plan);
  if (showQuestion) {
    result.hidden = true;
    return;
  }
  result.hidden = false;
  const hasRoute = Boolean(plan.can_plan !== false && plan.departure_time && plan.route_status === '조회 성공');
  const source = mode === 'preview' ? 'Playground에서 확인한 예시 결과'
    : mode === 'restored' ? '저장한 출발 계획' : '운영 Endpoint 조회 결과';
  addText(result, 'result-label', source);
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
    result.append(transitCredit.cloneNode(true));
  } else {
    addText(result, '', plan.clarification || plan.route_status || '약속 시간과 장소를 확인해 주세요.');
  }
}

function previewPlan(transcript, origin) {
  if (isDemoScenario(transcript, origin)) return DEMO_PLAN;
  if (!timeCheckExample || origin !== DEMO_ORIGIN) return null;

  if (transcript === timeCheckTranscript) {
    return {
      agreement_status: '확정', can_plan: false, date: timeCheckDate, time: '', place: timeCheckPlace,
      clarification: '12월 19일 약속은 오전 7시인가요, 오후 7시인가요?', route_status: '약속 확인 필요',
    };
  }
  const time = transcript === withConfirmations(timeCheckTranscript, '오전 7시') ? '07:00'
    : transcript === withConfirmations(timeCheckTranscript, '오후 7시') ? '19:00' : '';
  if (!time) return null;

  const earlyArrival = DEMO_PLAN.early_arrival_minutes;
  const travel = timeCheckRoute.travel_minutes;
  const departure = parseKoreanTime(timeCheckDate, time) - (travel + earlyArrival) * minuteMs;
  return {
    agreement_status: '확정', can_plan: true, date: timeCheckDate, time, place: timeCheckPlace,
    route_status: '조회 성공', travel_minutes: travel, early_arrival_minutes: earlyArrival,
    departure_time: formatKoreanTime(departure, timeCheckDate), departure_day_offset: 0, route_options: [timeCheckRoute],
  };
}

async function requestPlan(transcript, origin, includeTaxi = false) {
  const example = webModeKnown && !live ? previewPlan(transcript, origin) : null;
  if (example) return { mode: 'preview', plan: example };
  const response = await fetch('/api/plan', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transcript, origin, sessionId, ...(includeTaxi === true ? { includeTaxi: true } : {}) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '출발 계획을 가져올 수 없어요.');
  return data;
}

function applyPlan(data, transcript, origin) {
  renderRequestedPlan(data, origin);
  if (data.plan.can_plan === false || isCancelledPlan(data.plan) || !data.plan.departure_time
      || data.plan.route_status !== '조회 성공' || !Number.isFinite(parseKoreanTime(data.plan.date, data.plan.time))) return;

  const originKind = data.originKind ?? (origin === DEMO_ORIGIN ? 'demo' : origin.source);
  activePlan = { ...data, transcript, origin, originKind };
  updateDeparturePreview();
  persistPlan(activePlan);
  elements.reminder.hidden = data.mode !== 'live' || !Number.isFinite(getDepartureTimestamp(data.plan));
}

function updateDeparturePreview() {
  const disclosure = elements['departure-preview'];
  const context = activePlan?.mode === 'live' ? activePlan : null;
  const lastCheck = context?.privateResult;
  const now = Date.now();
  const departureAt = previewDepartureAt ?? Math.floor(now / minuteMs) * minuteMs;
  const estimate = context && compareDeparture(context.plan, lastCheck?.latest.plan ?? context.plan, departureAt);
  disclosure.hidden = estimate?.status !== 'available';
  if (disclosure.hidden) disclosure.open = false;
  if (!disclosure.open) {
    previewDepartureAt = null;
    return;
  }

  previewDepartureAt = departureAt;
  const referenceDate = kstDate.format(now);
  const clock = elements['departure-preview-time'];
  clock.dateTime = new Date(departureAt).toISOString();
  clock.textContent = formatKoreanTime(departureAt, referenceDate);
  const { arrival, lateMinutes } = estimate.recommended;
  const status = lateMinutes ? `${lateMinutes}분 지각 예상` : '약속 시간 내 도착';
  elements['departure-preview-arrival'].textContent = `대중교통 ${formatKoreanTime(arrival, referenceDate)} 도착 예상 · ${status}`;
  const origin = lastCheck?.source || context.origin.label;
  elements['departure-preview-source'].textContent = origin ? `${origin} · 조회한 경로 기준` : '조회한 경로 기준';
}

function placeKey(place) {
  return typeof place === 'string' ? place.normalize('NFC').replace(/\s+/g, '') : '';
}

function sameAppointment(plan, previous) {
  return plan.can_plan !== false && !isCancelledPlan(plan) && !plan.clarification
    && plan.date === previous.date && plan.time === previous.time
    && placeKey(plan.place) && placeKey(plan.place) === placeKey(previous.place);
}

async function loadPlan(transcript, origin, previous = null, answer = null) {
  const requestRevision = revision;
  const answeringQuestion = answer ? pendingQuestion : null;
  if (!answeringQuestion) pendingReview = previous;
  if (previous) showPlanStatus('live', '새 메시지로 약속이 바뀌었는지 확인 중이에요.');
  setPlanBusy(true);
  try {
    if (!isValidOrigin(origin)) {
      origin = await knownCurrentOrigin();
      if (requestRevision !== revision) return;
      if (!origin) throw new Error('출발지로 쓸 위치를 먼저 선택해 주세요.');
    }
    const data = await requestPlan(transcript, origin);
    if (requestRevision !== revision) return;
    if (answeringQuestion) {
      if (answer.place && data.plan.route_status === '조회 성공'
          && !placeKey(data.plan.place).includes(placeKey(answer.place.name))) {
        throw new Error('선택한 지점과 조회된 장소가 달라요.');
      }
      const placeChoices = answer.place ? getPlaceChoices(data.plan) : [];
      const asksForTime = data.plan.can_plan !== true && getMeridiemChoices(data.plan.clarification).length > 0;
      if (answer.place && !placeChoices.length && !asksForTime && !isCancelledPlan(data.plan)
          && (data.plan.route_status !== '조회 성공' || !data.plan.departure_time)) {
        throw new Error(data.plan.clarification || data.plan.route_status || '선택한 장소까지의 경로를 조회하지 못했어요.');
      }
      if (answer.time) confirmedTimeAnswer = answer.time;
      if (answer.place && !placeChoices.length) confirmedPlaceAnswer = answer.place;
      pendingQuestion = null;
    }
    const confirmedUnchanged = previous && sameAppointment(data.plan, previous.context.plan);
    applyPlan(confirmedUnchanged ? previous.context : data, currentTranscript(), origin);
    const cancelled = isCancelledPlan(data.plan);
    if (activePlan || cancelled) pendingReview = null;
    if (confirmedUnchanged) {
      clearPrivateMessage(planMessage);
      if (previous.reminderAt !== null) startReminder(previous.reminderAt);
      const { privateResult, privateReminderAt } = previous.context;
      if (privateResult) {
        const { latest, checkedAt, source } = privateResult;
        renderPrivateComparison(activePlan, latest, checkedAt, source);
      } else if (privateReminderAt && Date.now() - privateReminderAt < minuteMs) {
        showDepartureReminder(activePlan, privateReminderAt);
      }
    } else if (cancelled) {
      showPlanStatus(data.mode, '약속이 취소됐어요. 출발 계획을 해제했어요.');
    } else if (answeringQuestion && activePlan) {
      const title = answer.place ? '약속 장소를 확인했어요. 출발 계획을 만들었어요.'
        : `${answer.time}로 확인했어요. 출발 계획을 만들었어요.`;
      const button = showPlanStatus(data.mode, title, { plan: activePlan.plan });
      button.focus({ preventScroll: true });
    } else if (previous && activePlan) {
      showPlanStatus(data.mode, '약속이 바뀌어 새 출발 계획을 만들었어요.', { plan: activePlan.plan });
    } else if (!pendingQuestion && (previous || answeringQuestion)) {
      const title = data.plan.clarification ? '약속 정보를 다시 확인해 주세요.' : '출발 계획을 확인하지 못했어요.';
      showPlanStatus(data.mode, title, {
        detail: data.plan.clarification || data.plan.route_status,
        retry: data.plan.clarification ? null : retryPlan(origin, previous),
      });
    }
    if (data.mode === 'preview') updatePreviewNotice();
    else void checkPrivateDeparture();
  } catch (error) {
    if (requestRevision !== revision) return;
    if (answeringQuestion && pendingQuestion === answeringQuestion) {
      answeringQuestion.feedback.textContent = `${error.message} 다시 눌러 주세요.`;
      for (const button of answeringQuestion.buttons) button.disabled = false;
      return;
    }
    if (previous) {
      showPlanStatus('live', '약속 변경을 확인하지 못했어요.', { detail: error.message, retry: retryPlan(origin, previous) });
    } else {
      elements.result.textContent = error.message;
      elements.result.hidden = false;
    }
  } finally {
    if (requestRevision === revision) setPlanBusy(false);
  }
}

function checkPlanAfterMessage(text) {
  if (!mayChangeAppointment(text)) {
    if (activePlan) activePlan.transcript = currentTranscript();
    updateMobilePlan(activePlan?.plan);
    return;
  }

  const previous = pendingReview ?? (activePlan ? { context: activePlan, reminderAt } : null);
  confirmedTimeAnswer = '';
  confirmedPlaceAnswer = null;
  resetPlan();
  if (previous?.context.mode === 'live') {
    void loadPlan(currentTranscript(), previous.context.origin, previous);
  } else if (webModeKnown && !live) {
    elements['chat-plan-notice'].textContent = '예시의 약속 정보가 달라질 수 있어요. ‘다시 시작’을 눌러 주세요.';
  }
}

function clearPrivateMessage(message) {
  message.hidden = true;
  message.replaceChildren();
}

function showPrivateMessage(message, context, checkedAt, source = '') {
  message.replaceChildren();
  message.hidden = false;
  const author = addText(message, 'private-message-author', '', 'div');
  addText(author, '', 'MeetCue', 'strong');
  addText(author, 'private-message-label', '나만 보기', 'span');
  if (context.mode === 'preview') addText(author, 'private-message-label', '시연 예시', 'span');
  if (source) {
    const clock = formatKoreanTime(Math.floor(checkedAt / 60000) * 60000, context.plan.date);
    addText(author, 'private-message-time', `${source} · ${clock} 기준`, 'span');
  }
  return message;
}

function showPrivateMessageInView(message) {
  window.requestAnimationFrame(() => {
    if (message.hidden) return;
    const thread = elements['chat-thread'];
    thread.scrollTop = message.offsetTop - 12;
  });
}

function openMobilePlan() {
  setMobilePlanExpanded(true);
  mobilePlanToggle.focus({ preventScroll: true });
}

function addPrivateButton(card, label, click) {
  const actions = addText(card, 'private-message-actions', '', 'div');
  const button = addText(actions, 'outline-button', label, 'button');
  button.type = 'button';
  button.addEventListener('click', click);
  return button;
}

function showPlanStatus(mode, title, { detail, plan, retry } = {}) {
  const card = showPrivateMessage(planMessage, { mode });
  addText(card, 'private-message-headline', title, 'h3');
  const description = plan ? `${formatMeeting(plan)} · ${plan.place}` : detail;
  if (description) addText(card, 'private-message-route', description);
  const button = plan ? addPrivateButton(card, '출발 계획 보기', openMobilePlan)
    : retry ? addPrivateButton(card, '다시 확인', retry) : null;
  setMobilePlanExpanded(false);
  showPrivateMessageInView(card);
  return button;
}

function retryPlan(origin, previous = null) {
  const requestRevision = revision;
  return () => {
    if (requestRevision !== revision || elements['plan-button'].disabled) return;
    if (!previous) {
      clearPrivateMessage(planMessage);
      openMobilePlan();
    }
    void loadPlan(currentTranscript(), origin, previous);
  };
}

function showDepartureReminder(context, scheduledAt) {
  if (!departureMessage.hidden && context.privateReminderAt === scheduledAt) return;

  context.privateResult = null;
  const card = showPrivateMessage(departureMessage, context);
  context.privateReminderAt = scheduledAt;
  if (context.mode === 'live') {
    elements['reminder-toggle'].hidden = true;
    reminderTimer = setTimeout(() => {
      reminderTimer = null;
      void checkPrivateDeparture();
    }, scheduledAt + minuteMs - Date.now());
  }
  addText(card, 'private-message-headline', '권장 출발 시각이 됐어요.', 'h3');
  const clock = formatKoreanTime(scheduledAt, context.plan.date);
  addText(card, 'private-message-route', `${clock} 출발 · ${context.plan.place}`);
  addPrivateButton(card, '출발 계획 보기', openMobilePlan);
  showPrivateMessageInView(card);
}

function normalizePlaceChoice(candidate) {
  const name = typeof candidate?.name === 'string' ? candidate.name.replace(/\s+/g, ' ').trim() : '';
  if (!name) return null;
  const address = typeof candidate.address === 'string' ? candidate.address.replace(/\s+/g, ' ').trim() : '';
  return { name, address };
}

function getPlaceChoices(plan) {
  if (isCancelledPlan(plan) || plan.route_status === '조회 성공' || !Array.isArray(plan.place_candidates)) return [];
  const choices = new Map();
  for (const candidate of plan.place_candidates) {
    const place = normalizePlaceChoice(candidate);
    if (place) choices.set(JSON.stringify([place.name, place.address]), { place });
  }
  return [...choices.values()];
}

function renderRequestedPlan(data, origin) {
  const { plan } = data;
  const timeChoices = !isCancelledPlan(plan) && plan.can_plan !== true
    ? getMeridiemChoices(plan.clarification).map((time) => ({ time })) : [];
  const placeChoices = timeChoices.length ? [] : getPlaceChoices(plan);
  const choices = timeChoices.length ? timeChoices : placeChoices;
  renderPlan(plan, data.restored ? 'restored' : data.mode, choices.length > 0);
  if (!choices.length) return;

  const card = showPrivateMessage(planMessage, data);
  const title = placeChoices.length ? (placeChoices.length === 1 ? '이 장소가 맞나요?' : '어느 지점에서 만나요?') : plan.clarification;
  addText(card, 'private-message-headline', title, 'h3');
  const actions = addText(card, placeChoices.length ? 'private-place-options private-message-actions'
    : 'origin-actions private-message-actions', '', 'div');
  const buttons = choices.map((answer) => {
    const button = addText(actions, answer.place ? 'outline-button private-place-option' : 'outline-button', answer.time ?? '', 'button');
    button.type = 'button';
    if (answer.place) {
      addText(button, '', answer.place.name, 'strong');
      if (answer.place.address) addText(button, 'private-place-address', answer.place.address, 'span');
    }
    button.addEventListener('click', () => {
      if (pendingQuestion !== question || elements['plan-button'].disabled) return;
      for (const option of buttons) option.disabled = true;
      feedback.textContent = '출발 계획을 확인 중이에요.';
      void loadPlan(currentTranscript(answer), origin, null, answer);
    });
    return button;
  });
  const feedback = addText(card, 'feedback', '');
  feedback.setAttribute('role', 'status');
  const question = { buttons, feedback };
  pendingQuestion = question;
  setMobilePlanExpanded(false);
  buttons[0].focus({ preventScroll: true });
  showPrivateMessageInView(card);
}

function addPrivateActions(message) {
  const actions = addText(message, 'origin-actions private-message-actions', '', 'div');
  const current = addText(actions, 'outline-button', '현재 위치에서 다시 확인', 'button');
  current.type = 'button';
  current.addEventListener('click', () => checkPrivateDeparture(() => getCurrentOrigin(navigator.geolocation)));
  if (savedOrigin) {
    const saved = addText(actions, 'outline-button', '저장한 출발지에서 확인', 'button');
    saved.type = 'button';
    saved.addEventListener('click', () => checkPrivateDeparture(() => savedOrigin));
  }
}

function privateUnavailable(context, text) {
  const message = showPrivateMessage(departureMessage, context);
  addText(message, 'private-message-headline', text, 'h3');
  addPrivateActions(message);
  showPrivateMessageInView(message);
}

function renderPrivateComparison(context, latest, checkedAt, source, origin = context.origin) {
  context.privateReminderAt = undefined;
  const assessment = evaluateOverdueDeparture(context.plan, latest.plan, checkedAt, true);
  if (assessment.status === 'not_due') {
    context.privateResult = null;
    updateDeparturePreview();
    departureMessage.hidden = true;
    return;
  }
  if (isCancelledPlan(latest.plan) || ['changed_appointment', 'clarification'].includes(assessment.status)) {
    resetPlan();
    renderRequestedPlan(latest, origin);
    if (isCancelledPlan(latest.plan)) {
      showPlanStatus(latest.mode, '약속이 취소됐어요. 출발 계획을 해제했어요.');
    } else if (!pendingQuestion) {
      showPlanStatus(latest.mode, '약속 정보를 다시 확인해 주세요.', {
        detail: latest.plan.clarification || '이전 출발 계획을 해제했어요.',
        retry: latest.plan.clarification ? null : retryPlan(origin),
      });
    }
    return;
  }

  const message = showPrivateMessage(departureMessage, context, checkedAt, source);
  if (assessment.status !== 'available') {
    addText(message, 'private-message-headline', assessment.message || '도착 시각을 계산할 수 없어요.', 'h3');
    if (context.mode === 'live') addPrivateActions(message);
    showPrivateMessageInView(message);
    return;
  }
  context.privateResult = { latest, checkedAt, source };
  updateDeparturePreview();
  const { transit, taxi } = assessment;
  const clock = (arrival) => formatKoreanTime(arrival, context.plan.date);
  addText(message, 'private-message-headline', transit.lateMinutes > 0 ? `권장 출발 시각이 지났어요. 대중교통으로는 최소 ${transit.lateMinutes}분 늦어요.`
    : '권장 출발 시각은 지났지만 대중교통으로 제시간에 도착할 수 있어요.', 'h3');
  const fare = Number.isSafeInteger(transit.fare_won) && transit.fare_won >= 0 ? ` · ${transit.fare_won.toLocaleString('ko-KR')}원` : '';
  addText(message, '', `가장 빠른 대중교통 · ${clock(transit.arrival)} 도착 예상${fare}`, 'strong');
  const steps = Array.isArray(transit.steps) ? transit.steps : [];
  const lines = [...new Set(steps.filter((step) => ['subway', 'bus'].includes(step?.mode))
    .map(({ line }) => typeof line === 'string' ? line.trim().replace(/^수도권\s+/, '') : '').filter(Boolean))];
  if (lines.length) addText(message, 'private-message-route', lines.join(' → '));
  addLateDraftButton(message, '대중교통', transit, context.plan.date);
  const details = addText(message, 'private-message-details', '', 'details');
  addText(details, '', '승하차·운행 정보 보기', 'summary');
  renderTransitDetails(details, transit);
  addScheduleReference(details);

  if (taxi) {
    const option = addText(message, 'private-message-taxi', '', 'div');
    addText(option, '', '택시를 타면 가장 빨리 도착할 수 있어요.', 'strong');
    const estimate = `${clock(taxi.arrival)} 도착 예상 · 약 ${taxi.fareWon.toLocaleString('ko-KR')}원`;
    const timing = taxi.lateMinutes ? `${taxi.lateMinutes}분 지각 예상` : '약속 시간 내 도착 예상';
    addText(option, '', `${estimate} · ${timing}`);
    addText(option, 'private-message-assumption', `승차 대기 ${taxi.pickupWaitMinutes}분 가정`);
    const link = addText(option, 'outline-button private-taxi-link', '카카오 T 열기', 'a');
    link.href = kakaoTaxiUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    addLateDraftButton(option, '택시', taxi, context.plan.date);
  }
  const credit = addText(message, 'private-message-credit', '', 'p');
  credit.append(transitCredit.cloneNode(true));
  if (context.mode === 'live') addPrivateActions(message);
  showPrivateMessageInView(message);
}

async function knownCurrentOrigin() {
  try {
    const permission = await navigator.permissions?.query({ name: 'geolocation' });
    return permission?.state === 'granted' ? await getCurrentOrigin(navigator.geolocation) : null;
  } catch {
    return null;
  }
}

async function checkPrivateDeparture(manualOrigin = null) {
  const context = activePlan;
  if (context?.mode !== 'live' || privateBusy || document.visibilityState !== 'visible') return;
  const now = Date.now();
  const departure = getDepartureTimestamp(context.plan);
  if (!Number.isFinite(departure) || now < departure + minuteMs
      || now > parseKoreanTime(context.plan.date, context.plan.time) + storageGraceMs) return;

  const id = appointmentId(context.plan);
  if (!manualOrigin && (checkedAppointments.has(id) || context.privatePromptShown)) {
    if (departureMessage.hidden) privateUnavailable(context, '권장 출발 시각이 지났어요. 지금 도착 가능성을 다시 확인할 수 있어요.');
    return;
  }

  privateBusy = true;
  const pending = showPrivateMessage(departureMessage, context);
  addText(pending, 'private-message-headline', '권장 출발 시각이 지났어요. 지금 도착 가능성을 확인 중이에요.', 'h3');
  showPrivateMessageInView(pending);
  try {
    const origin = manualOrigin ? await manualOrigin() : context.originKind === 'saved_origin' ? savedOrigin : await knownCurrentOrigin();
    if (activePlan !== context) return;
    if (document.visibilityState !== 'visible') {
      pending.hidden = true;
      return;
    }
    if (!origin) {
      context.privatePromptShown = true;
      privateUnavailable(context, '권장 출발 시각이 지났어요. 출발지를 선택하면 지금 도착할 시각을 확인할 수 있어요.');
      return;
    }
    checkedAppointments.add(id);
    const latest = await requestPlan(context.transcript, origin, true);
    if (activePlan !== context) return;
    renderPrivateComparison(context, latest, Date.now(), origin.label, origin);
  } catch (error) {
    if (activePlan === context) privateUnavailable(context, error.message || '도착 가능성을 확인하지 못했어요.');
  } finally {
    if (activePlan === context) privateBusy = false;
  }
}

function addLateDraftButton(parent, mode, route, meetingDate) {
  if (!route.lateMinutes) return;
  const eta = formatKoreanTime(route.arrival, meetingDate);
  const transport = mode === '택시' ? '택시로' : '대중교통으로';
  const draft = `미안해, ${transport} 지금 출발하면 ${eta}쯤 도착할 것 같아. 약속 시간보다 약 ${route.lateMinutes}분 늦을 것 같아.`;
  const notify = addText(parent, 'outline-button late-action', `${mode} 지각 알리기`, 'button');
  notify.type = 'button';
  notify.setAttribute('aria-label', `${mode} 지각 알리기 · 예상 ${eta} 도착`);
  notify.addEventListener('click', () => {
    const input = elements.message;
    let current = input.value.trimEnd();
    if (pendingLateDraft && current.endsWith(pendingLateDraft)) current = current.slice(0, -pendingLateDraft.length).trimEnd();
    const next = [current, draft].filter(Boolean).join(' ');
    if (input.maxLength >= 0 && next.length > input.maxLength) {
      elements['composer-feedback'].textContent = '입력 중인 메시지가 길어요. 문구를 줄인 뒤 다시 눌러 주세요.';
      return;
    }
    pendingLateDraft = draft;
    elements.sender.value = '윤정';
    setMobilePlanExpanded(false);
    input.value = next;
    input.focus();
    input.setSelectionRange(next.length, next.length);
    elements['composer-feedback'].textContent = '초안을 넣었어요. 내용을 확인하고 보내세요.';
  });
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

function setRoomMenuOpen(open) {
  roomList.hidden = !open;
  roomToggle.setAttribute('aria-expanded', String(open));
}

function isTimeCheckRoom() {
  return new URLSearchParams(window.location.search).get('example') === 'time-check';
}

function updateRoomHeader() {
  const name = timeCheckExample ? '하린' : '민지';
  roomToggle.textContent = name;
  elements['chat-room-members'].textContent = `${name}, 윤정`;
  const participant = elements.sender.options[1];
  participant.textContent = participant.value = name;
  elements['demo-time-control'].hidden = timeCheckExample;
  const activeLink = timeCheckExample ? elements['time-check-room-link'] : elements['pangyo-room-link'];
  roomList.querySelector('[aria-current="page"]')?.removeAttribute('aria-current');
  activeLink.setAttribute('aria-current', 'page');
}

function syncPreviewRoom() {
  if (live || !webModeKnown) return;
  const nextRoom = isTimeCheckRoom();
  if (nextRoom === timeCheckExample) return;
  timeCheckExample = nextRoom;
  updateRoomHeader();
  resetExample();
}

roomToggle.addEventListener('click', () => setRoomMenuOpen(roomList.hidden));
roomList.addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (!link || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  setRoomMenuOpen(false);
  if (!link.hasAttribute('aria-current')) {
    window.history.pushState(null, '', link.href);
    syncPreviewRoom();
  }
  roomToggle.focus({ preventScroll: true });
});
window.addEventListener('popstate', () => {
  setRoomMenuOpen(false);
  syncPreviewRoom();
});
document.addEventListener('click', (event) => {
  if (!roomList.hidden && !roomToggle.contains(event.target) && !roomList.contains(event.target)) setRoomMenuOpen(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented || roomList.hidden) return;
  event.preventDefault();
  setRoomMenuOpen(false);
  roomToggle.focus();
});

elements['message-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  const text = elements.message.value.trim();
  if (!text) return;
  const message = { sender: elements.sender.value, text, sentDate: kstDate.format(new Date()) };
  messages.push(message);
  appendMessage(message);
  elements.message.value = '';
  elements['composer-feedback'].textContent = '';
  pendingLateDraft = '';
  checkPlanAfterMessage(text);
  elements.message.focus();
});

function resetExampleMessages() {
  messages.splice(0, messages.length, ...(timeCheckExample ? timeCheckMessages : DEMO_MESSAGES));
  elements.messages.replaceChildren();
  for (const message of messages) appendMessage(message);
}

function resetExample() {
  restoredTranscript = '';
  confirmedTimeAnswer = '';
  confirmedPlaceAnswer = null;
  elements['restored-appointment'].hidden = true;
  resetExampleMessages();
  elements.message.value = '';
  elements['composer-feedback'].textContent = '';
  elements.sender.value = '윤정';
  pendingLateDraft = '';
  selectOrigin(DEMO_ORIGIN);
  setMobilePlanExpanded(false);
  startPreviewNotice();
}

elements['reset-example'].addEventListener('click', resetExample);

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

elements['demo-origin'].addEventListener('click', () => {
  selectOrigin(DEMO_ORIGIN);
  updatePreviewNotice();
});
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
  if (!isValidOrigin(selectedOrigin)) {
    elements['location-status'].textContent = '출발지를 먼저 선택해 주세요. 현재 위치 사용을 누르면 위치를 확인할 수 있어요.';
    elements.locate.focus();
    return;
  }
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
document.addEventListener('visibilitychange', () => checkPrivateDeparture());
window.addEventListener('focus', () => checkPrivateDeparture());
window.addEventListener('pageshow', () => {
  setRoomMenuOpen(false);
  if (pendingQuestion || departureMessage.hidden) showPrivateMessageInView(planMessage);
  else showPrivateMessageInView(departureMessage);
  void checkPrivateDeparture();
});

elements['departure-preview'].addEventListener('toggle', updateDeparturePreview);
elements['departure-preview-earlier'].addEventListener('click', () => stepDeparturePreview(-timeStepMs));
elements['departure-preview-later'].addEventListener('click', () => stepDeparturePreview(timeStepMs));

function stepDeparturePreview(offset) {
  if (previewDepartureAt === null) return;
  previewDepartureAt += offset;
  updateDeparturePreview();
}

const demoDayLength = 24 * 60 * minuteMs;

elements['demo-time-earlier'].addEventListener('click', () => stepPreviewTime(-timeStepMs));
elements['demo-time-later'].addEventListener('click', () => stepPreviewTime(timeStepMs));
elements['demo-time'].addEventListener('input', updatePreviewNotice);
elements['demo-time'].addEventListener('change', updatePreviewNotice);

elements.copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(createAgentInput(currentTranscript(), selectedOrigin));
    elements['copy-status'].textContent = '복사했어요. Playground 실행 입력에 붙여 넣을 수 있어요.';
  } catch {
    elements['copy-status'].textContent = '클립보드에 복사할 수 없어요. 브라우저 권한을 확인해 주세요.';
  }
});

function startPreviewNotice() {
  if (timeCheckExample) {
    void loadPlan(currentTranscript(), selectedOrigin);
    return;
  }
  const time = elements['demo-time'];
  time.value = time.defaultValue;
  updatePreviewNotice();
}

function stepPreviewTime(offset) {
  elements['demo-time'].valueAsNumber += offset;
  updatePreviewNotice();
}

function updatePreviewNotice() {
  const time = elements['demo-time'];
  const milliseconds = time.valueAsNumber;
  const hasTime = Number.isFinite(milliseconds);
  elements['demo-time-earlier'].disabled = !hasTime || milliseconds < timeStepMs;
  elements['demo-time-later'].disabled = !hasTime || milliseconds >= demoDayLength - timeStepMs;

  const transcript = currentTranscript();
  if (live || !webModeKnown || !isDemoScenario(transcript, selectedOrigin)) return;
  const checkedAt = parseKoreanTime(DEMO_PLAN.date, time.value);
  if (!Number.isFinite(checkedAt)) {
    departureMessage.hidden = true;
    return;
  }
  if (!activePlan) applyPlan({ mode: 'preview', plan: DEMO_PLAN }, transcript, DEMO_ORIGIN);
  if (activePlan?.mode !== 'preview' || (!departureMessage.hidden && activePlan.privateResult?.checkedAt === checkedAt)) return;
  if (checkedAt === getDepartureTimestamp(activePlan.plan)) {
    showDepartureReminder(activePlan, checkedAt);
    return;
  }
  renderPrivateComparison(activePlan, activePlan, checkedAt, '예상 경로');
}

function restoreLivePlan() {
  const stored = readStoredPlan();
  if (!stored || revision !== 0) return;
  const { plan, originKind } = stored;
  confirmedTimeAnswer = typeof stored.confirmedTimeAnswer === 'string' ? stored.confirmedTimeAnswer : '';
  confirmedPlaceAnswer = normalizePlaceChoice(stored.confirmedPlaceAnswer);
  const origin = originKind === 'demo' ? DEMO_ORIGIN : originKind === 'saved_origin' ? savedOrigin
    : { source: 'current_location', label: '현재 위치' };
  selectedOrigin = origin ?? { source: 'saved_origin', label: '저장 위치 선택 필요' };
  const hasOriginalDemoChat = stored.transcript === demoTranscript;
  if (!hasOriginalDemoChat) {
    restoredTranscript = stored.transcript;
    messages.length = 0;
    elements.messages.replaceChildren();
    const restored = elements['restored-appointment'];
    restored.textContent = `저장한 약속 · ${plan.place} · ${formatMeeting(plan)}`;
    restored.hidden = false;
  }
  updateOrigin();
  applyPlan({ mode: 'live', plan, originKind, restored: true }, currentTranscript(), selectedOrigin);
  void checkPrivateDeparture();
}

function setWebMode(operating) {
  live = operating;
  webModeKnown = true;
  timeCheckExample = !live && isTimeCheckRoom();
  elements['chat-room-name'].hidden = !live;
  roomToggle.hidden = live;
  if (!live) updateRoomHeader();
  elements.mode.textContent = live ? '운영 모드' : 'Playground 미리보기';
  elements['copy-area'].hidden = live;
  elements['reset-example'].hidden = live;
  elements['demo-time-control'].hidden = live || timeCheckExample;
  elements['plan-storage-note'].hidden = !live;
  updateMobilePlan();
  if (live) restoreLivePlan();
  else {
    if (timeCheckExample) resetExampleMessages();
    startPreviewNotice();
  }
}

try {
  const response = await fetch('/api/status');
  if (!response.ok) throw new Error('status');
  const status = await response.json();
  setWebMode(status.live);
} catch {
  elements.mode.textContent = '서버 연결 확인 필요';
}
