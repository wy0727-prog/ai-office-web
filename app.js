'use strict';

/* ────────────────────────────────────────────────────────────────
 * AI 비서실 대시보드 (정적 페이지)
 *  · 로그인: Google ID 토큰 → 릴레이가 24시간 세션 토큰 발급
 *  · 세션 토큰은 sessionStorage 에만 저장, 401 이면 로그아웃 화면
 *  · 탭 1 비서실 지시: 대상 선택 → 1회 질문 · 25초 폴링 · 화면에 뜨면 즉시 ack
 *  · 탭 2 결론·결정 보드: 회의별 요약 카드 · 카테고리 탭 · 원문 접기
 *      - 4/6/8/10/20턴 또는 ∞ 무제한, ⚡즉각/1·3·5·10분 간격
 *      - 참여 구성: ✨🎨 제미나이↔뮤즈(실시간 핑퐁, 기본·추천) · 피클+제미나이 · 전체 3인 · 피클+뮤즈
 *      - 진행 중인 회의는 카드에서 🛑 회의 종료
 *      - 📣 팀장(피클) 중간 피드백(`injected`)은 카드 요약과 대화 원문에 따로 보여 준다
 *  · ✨ 제미나이는 서버가 직접 답하므로(즉시 응답) 송신 직후 몇 초만 더 확인
 * ──────────────────────────────────────────────────────────────── */

const CONFIG = (typeof window !== 'undefined' && window.AI_OFFICE_CONFIG) || {};

const KEYS = {
  session: 'ai_office_session',
  mode: 'ai_office_chat_mode',
  turns: 'ai_office_chat_turns',
  interval: 'ai_office_chat_interval',
  tab: 'ai_office_tab',
  target: 'ai_office_target',
  chatTarget: 'ai_office_chat_target',
  members: 'ai_office_meeting_members',
  category: 'ai_office_board_category',
  singles: 'ai_office_singles_open',
  composer: 'ai_office_composer_open',
};

const POLL_OFFICE_MS = 25_000;
const POLL_ROOM_MS = 28_000;
const LABEL_TICK_MS = 5_000;

/* 제미나이는 서버가 바로 답하므로 송신 직후 이 시점들에 한 번 더 확인한다. */
const QUICK_REFRESH_MS = [1_500, 4_000, 9_000];

const AGENTS = {
  me: { name: '나', emoji: '🙋' },
  gemini: { name: '제미나이', emoji: '✨' },
  pickle: { name: '피클 AI', emoji: '🥒' },
  muse: { name: '메타 뮤즈', emoji: '🎨' },
};

const TARGETS = ['pickle', 'gemini', 'muse'];
const MEMBERS = {
  // 실시간 핑퐁: 피클 차례 없이 제미나이 ↔ 뮤즈만. 피클은 중간 피드백만 넣는다.
  gemini_muse: { label: '✨🎨 제미나이↔뮤즈 (실시간)', who: '제미나이 · 뮤즈' },
  pickle_gemini: { label: '피클 + 제미나이', who: '피클 · 제미나이' },
  all: { label: '전체 3인', who: '제미나이 · 피클 · 뮤즈' },
  muse_pickle: { label: '피클 + 뮤즈', who: '뮤즈 · 피클' },
};
/* 회의 참여 구성 기본값 — 실시간 핑퐁을 추천한다. */
const DEFAULT_MEMBERS = 'gemini_muse';

/* 회의 턴 수 선택지 — 0 은 무제한(∞). */
const TURN_CHOICES = [4, 6, 8, 10, 20, 0];
/* 턴 사이 간격(초) 선택지 — 서버가 받는 값과 같다. */
const INTERVALS = [0, 60, 180, 300, 600];

/* 결론·결정 보드 카테고리. 주제 문구로 자동 분류한다. */
const CATEGORIES = {
  all: { label: '전체', emoji: '📋' },
  sales: { label: '신규매출', emoji: '🎯' },
  agency: { label: '대행사', emoji: '🤝' },
  crm: { label: 'CRM', emoji: '🛠' },
  general: { label: '일반', emoji: '🗂' },
};
const CATEGORY_TABS = ['all', 'sales', 'agency', 'crm'];
const CATEGORY_KEYWORDS = {
  // 좁은 주제부터 본다(CRM → 대행사 → 신규매출 → 일반).
  crm: ['crm', '수집기', '자동화', '프로그램', '배포', 'api', '기능', 'db', '엑셀', '대시보드', '앱'],
  agency: ['대행사', '파트너', '제휴', '협업', '에이전시', '총판', '업체'],
  sales: ['매출', '신규', '리드', '캠페인', '콜드메일', '콜드', '제안', '영업', '견적', '런칭', '광고', '전환', '체험단', '미팅'],
};

const LOGIN_MESSAGES = {
  'e-mail is not allowed': '허용된 Google 계정이 아니에요.',
  'Google e-mail is not verified': '이메일 인증이 끝나지 않은 계정이에요.',
  'invalid Google ID token': '로그인 토큰이 올바르지 않아요. 다시 시도해 주세요.',
  'wrong audience': '이 페이지에 허용된 클라이언트가 아니에요.',
  'wrong issuer': 'Google 로그인 토큰이 아니에요.',
  'ALLOWED_EMAILS is not configured': '서버에 허용 이메일이 설정되지 않았어요.',
  'GOOGLE_CLIENT_ID is not configured': '서버에 Google 클라이언트 ID가 설정되지 않았어요.',
  'rate limit exceeded': '요청이 너무 잦아요. 잠시 뒤 다시 시도해 주세요.',
};

/* ══════════════════════════════════════════════════════════════
 * 순수 함수 — node 에서도 그대로 검사한다
 * ══════════════════════════════════════════════════════════════ */

/** `[자동 회의 2/4] 주제` / `[자동 회의 2/∞] 주제` 머리말을 떼고 {turn, max, body}. */
function parseMeeting(message) {
  const text = typeof message === 'string' ? message : '';
  const match = /^\[자동 회의 (\d+)\/(\d+|∞)\]\s*([\s\S]*)$/.exec(text);
  if (!match) return { turn: null, max: null, body: text };
  return {
    turn: Number(match[1]),
    max: match[2] === '∞' ? Infinity : Number(match[2]),
    body: match[3].trim(),
  };
}

/** 회의 최대 턴 수 → 화면 표기(무제한은 ∞). */
function maxTurnsLabel(max) {
  return Number.isFinite(max) ? String(max) : '∞';
}

/** 항목 하나의 회의 최대 턴. 0(무제한)은 Infinity 로 읽는다. */
function itemMaxTurns(item, parsed) {
  if (parsed && parsed.max === Infinity) return Infinity;
  if (parsed && Number.isFinite(parsed.max) && parsed.max > 0) return parsed.max;
  const raw = Number(item && item.max_turns);
  if (!Number.isFinite(raw)) return 1;
  if (raw === 0) return Infinity;
  return raw > 0 ? raw : 1;
}

/** source → 말하는 사람 키 */
function agentForKey(source) {
  if (source === 'gemini') return 'gemini';
  return source === 'pickle' ? 'pickle' : 'muse';
}

function agentLabel(source) {
  return (AGENTS[agentForKey(source)] || AGENTS.muse).name;
}

/** 긴 글을 한 줄로 눌러 자른다. */
function clip(text, limit) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  return `${flat.slice(0, limit - 1)}…`;
}

/** 결론·참여자 한 줄에 쓸 첫 문장(문장부호나 길이에서 자른다). */
function firstSentence(text, limit = 72) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const stop = flat.search(/[.!?。]/);
  const cut = stop > 0 && stop < limit ? flat.slice(0, stop + 1) : flat;
  return clip(cut, limit);
}

/** 주제 문구 → 카테고리 키(all 제외). */
function categoriseTopic(topic) {
  const text = String(topic || '').toLowerCase();
  if (!text) return 'general';
  const hit = (words) => words.some((word) => text.includes(word));
  if (hit(CATEGORY_KEYWORDS.crm)) return 'crm';
  if (hit(CATEGORY_KEYWORDS.agency)) return 'agency';
  if (hit(CATEGORY_KEYWORDS.sales)) return 'sales';
  return 'general';
}

function intervalLabel(seconds) {
  const value = Number(seconds) || 0;
  if (!value) return '⚡ 즉각';
  return `${Math.round(value / 60)}분 간격`;
}

function turnsChoiceLabel(turns) {
  const value = Number(turns);
  return value > 0 ? `${value}턴` : '∞ 무제한';
}

/** 남은 시간을 m:ss 로. */
function clockLabel(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** 릴레이 항목 배열 → 화면에 그릴 대화 블록 배열 */
function buildMessages(items) {
  const out = [];
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (!item || !item.id) return;
    const parsed = parseMeeting(item.message);
    const turn = parsed.turn || Number(item.turn_index) || 1;
    const max = itemMaxTurns(item, parsed);
    const inMeeting = Boolean(item.meeting_id) && turn >= 2;
    // `stopped` 는 “이 턴이 종료로 취소됨”이라는 뜻이다(회의 전체 종료 표시와 다름).
    const cancelled = item.status === 'stopped';
    const pending = item.status === 'pending';

    // 팀장(피클) 중간 피드백 — 턴을 차지하지 않는 별도 말풍선으로.
    if (item.injected) {
      out.push({
        kind: 'feedback',
        id: `${item.id}:feedback`,
        who: 'pickle',
        text: item.reply || item.message || '',
        at: item.replied_at || item.created_at,
        turn: Number(item.turn_index) || 0,
      });
      return;
    }

    if (inMeeting) {
      const text = cancelled
        ? `🛑 회의 ${turn}/${maxTurnsLabel(max)} · ${agentLabel(item.source)} 몫이 종료로 취소됐어요`
        : `🤝 회의 ${turn}/${maxTurnsLabel(max)} · ${agentLabel(item.source)}에게 ${
            pending ? '전달 중' : '전달 완료'
          }`;
      out.push({
        kind: 'badge',
        id: `${item.id}:badge`,
        text,
        at: item.created_at,
        pending,
        stopped: cancelled,
      });
    } else {
      out.push({
        kind: 'me',
        id: item.id,
        text: parsed.body || item.message || '',
        at: item.created_at,
        pending,
        stopped: cancelled,
        max,
      });
    }

    if (item.status === 'done' && item.reply) {
      out.push({
        kind: 'agent',
        id: `${item.id}:reply`,
        who: agentForKey(item.source),
        text: item.reply,
        at: item.replied_at || item.created_at,
      });
    }
  });
  return out;
}

/** 회의별로 묶어 결론·결정 보드 카드 데이터를 만든다(최근 활동 순).
 *
 * `injected`(팀장 피드백) 항목은 회의 턴이 아니므로 turn/turnCount/결론/발언자
 * 계산에서 빼고, 따로 `feedback` 목록으로 넘겨 카드에 📣 줄로 보여 준다.
 */
function groupMeetings(items) {
  const groups = new Map();
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (!item || !item.id || !item.meeting_id) return;
    if (!groups.has(item.meeting_id)) groups.set(item.meeting_id, []);
    groups.get(item.meeting_id).push(item);
  });

  const meetings = [];
  groups.forEach((turns, meetingId) => {
    turns.sort((a, b) => {
      const delta = (Number(a.turn_index) || 1) - (Number(b.turn_index) || 1);
      return delta !== 0 ? delta : String(a.created_at).localeCompare(String(b.created_at));
    });
    const first = turns[0];
    const realTurns = turns.filter((entry) => !entry.injected);
    const feedback = turns.filter(
      (entry) => entry.injected && String(entry.reply || '').trim()
    );
    const last = realTurns[realTurns.length - 1] || turns[turns.length - 1];
    const parsedLast = parseMeeting(last.message);
    const max = itemMaxTurns(last, parseMeeting(first.message));
    const turn = Math.max(
      parsedLast.turn || 0,
      ...realTurns.map((entry) => Number(entry.turn_index) || 0)
    );
    const stopped = turns.some((entry) => entry.status === 'stopped' || entry.meeting_stopped);
    const pending = last.status === 'pending';
    const awaiting = Boolean(last.awaiting_next_turn);
    const active = !stopped && (pending || awaiting);
    const lastAt = turns.reduce((acc, entry) => {
      const at = entry.replied_at || entry.created_at || '';
      return at > acc ? at : acc;
    }, '');
    const topic =
      clip(last.topic || first.topic || parsedLast.body.split('\n')[0] || '회의', 90) || '회의';
    const done = realTurns.filter(
      (entry) => entry.status === 'done' && String(entry.reply || '').trim()
    );

    const conclusionItem =
      [...done].reverse().find((entry) => /결론|END|정리하면|요약하면|결정|추천/.test(entry.reply)) ||
      done[done.length - 1] ||
      null;

    const voices = [];
    const byWho = new Map();
    done.forEach((entry) => {
      const who = agentForKey(entry.source);
      const text = firstSentence(entry.reply, 72);
      if (text) byWho.set(who, { who, text, turn: Number(entry.turn_index) || 0 });
    });
    byWho.forEach((voice) => voices.push(voice));
    voices.sort((a, b) => a.turn - b.turn);

    const interval = Number(last.turn_interval_sec) || 0;
    const due = last.next_turn_due_at ? Date.parse(last.next_turn_due_at) : NaN;

    meetings.push({
      id: meetingId,
      topic,
      category: categoriseTopic(topic),
      mode: last.meeting_mode || first.meeting_mode || 'muse_pickle',
      turns,
      turnCount: realTurns.length,
      turn,
      max,
      maxLabel: maxTurnsLabel(max),
      unlimited: max === Infinity,
      remaining: max === Infinity ? null : Math.max(0, max - turn),
      interval,
      intervalLabel: intervalLabel(interval),
      stopped,
      active,
      awaiting,
      dueAt: Number.isFinite(due) ? due : null,
      lastAt,
      conclusion: conclusionItem ? clip(conclusionItem.reply, 200) : '',
      conclusionTurn: conclusionItem ? Number(conclusionItem.turn_index) || 1 : 0,
      voices,
      feedback: feedback.map((entry) => ({
        text: clip(entry.reply, 200),
        turn: Number(entry.turn_index) || 0,
        at: entry.replied_at || entry.created_at,
      })),
      feedbackCount: feedback.length,
    });
  });

  meetings.sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
  return meetings;
}

/** 회의가 아닌 1회 질문/답변(최근 순). */
function singleItems(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && item.id && !item.meeting_id)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/** 지금 진행 중인 회의(가장 최근 활동) — 없으면 null. */
function activeMeeting(items) {
  return groupMeetings(items).find((meeting) => meeting.active) || null;
}

/** UTC ISO → HH:MM (기기 시간대) */
function formatTime(iso) {
  if (!iso) return '';
  const normalised = /Z$|[+-]\d\d:?:\d\d$/.test(iso) ? iso : `${iso}Z`;
  const date = new Date(normalised);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseMeeting,
    buildMessages,
    formatTime,
    agentLabel,
    agentForKey,
    groupMeetings,
    singleItems,
    activeMeeting,
    categoriseTopic,
    intervalLabel,
    turnsChoiceLabel,
    maxTurnsLabel,
    itemMaxTurns,
    clockLabel,
    firstSentence,
    clip,
    CATEGORIES,
    TURN_CHOICES,
    INTERVALS,
  };
}

/* ══════════════════════════════════════════════════════════════
 * 브라우저
 * ══════════════════════════════════════════════════════════════ */

function boot() {
  const state = {
    session: null,
    tab: 'office',
    officeTarget: 'gemini',
    chatTarget: 'gemini',
    meetingMembers: DEFAULT_MEMBERS,
    chatMode: 'single',
    chatTurns: 4,
    chatInterval: 0,
    category: 'all',
    expanded: new Set(),
    singlesOpen: false,
    composerOpen: true,
    office: new Map(),
    feed: [],
    stickToBottom: true,
    pollTimer: null,
    labelTimer: null,
    quickTimers: [],
    busy: false,
    stopping: false,
  };

  const dom = {};
  ['login-screen', 'login-hint', 'google-button', 'app-screen', 'me-email', 'logout-btn',
   'tab-btn-office', 'tab-btn-room', 'tab-office', 'tab-room', 'target-pills',
   'office-input', 'office-send', 'office-poll', 'office-list', 'office-empty',
   'chat-sync', 'chat-list', 'chat-empty', 'cat-tabs',
   'mode-pills', 'composer-top', 'composer-hide', 'composer-summary', 'composer-settings',
   'turns-pills', 'turns-row', 'interval-pills', 'interval-row',
   'members-pills', 'members-row',
   'chat-target-pills', 'chat-target-row', 'chat-input', 'chat-send', 'toast'].forEach((id) => {
    dom[id] = document.getElementById(id);
  });

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const relayUrl = () => String(CONFIG.RELAY_URL || '').replace(/\/+$/, '');

  /* ── 세션 ─────────────────────────────────────────────── */
  function readSession() {
    try {
      const raw = sessionStorage.getItem(KEYS.session);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!saved || !saved.token || !saved.expiresAt) return null;
      if (saved.expiresAt * 1000 <= Date.now()) {
        sessionStorage.removeItem(KEYS.session);
        return null;
      }
      return saved;
    } catch (error) {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    try {
      sessionStorage.setItem(KEYS.session, JSON.stringify(session));
    } catch (error) {
      /* 사생활 보호 모드 등에서 저장이 막혀도 이번 화면은 계속 쓴다 */
    }
  }

  function signOut(reason) {
    state.session = null;
    sessionStorage.removeItem(KEYS.session);
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
    stopLabelTicker();
    clearQuickRefresh();
    state.office.clear();
    state.feed = [];
    state.expanded.clear();
    dom['app-screen'].hidden = true;
    dom['login-screen'].hidden = false;
    dom['office-list'].textContent = '';
    dom['chat-list'].textContent = '';
    showHint(reason || '');
    setupGoogle();
  }

  function showHint(message) {
    dom['login-hint'].textContent = message || '';
    dom['login-hint'].hidden = !message;
  }

  function toast(message, tone) {
    dom.toast.textContent = message;
    dom.toast.className = `toast${tone === 'error' ? ' is-error' : ''}`;
    dom.toast.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      dom.toast.hidden = true;
    }, 2600);
  }

  /* ── API ─────────────────────────────────────────────── */
  async function api(path, options = {}) {
    if (!relayUrl()) throw new Error('릴레이 주소가 설정되지 않았어요.');
    const headers = { 'Content-Type': 'application/json' };
    if (state.session) headers.Authorization = `Bearer ${state.session.token}`;

    const response = await fetch(`${relayUrl()}${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    if (response.status === 401) {
      signOut('로그인이 만료됐어요. 다시 로그인해 주세요.');
      throw new Error('unauthorized');
    }

    let data = {};
    try {
      data = await response.json();
    } catch (error) {
      data = {};
    }

    if (!response.ok) {
      const retry = response.headers.get('Retry-After');
      if (response.status === 429) {
        throw new Error(`요청이 너무 잦아요. ${retry || 10}초 뒤에 다시 시도해 주세요.`);
      }
      throw new Error(data.detail || `요청이 실패했어요 (${response.status})`);
    }
    return data;
  }

  /* ── Google 로그인 ────────────────────────────────────── */
  function waitForGoogle(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      (function tick() {
        if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
        if (Date.now() - started > timeoutMs) return reject(new Error('GIS'));
        setTimeout(tick, 150);
      })();
    });
  }

  async function setupGoogle() {
    dom['google-button'].textContent = '';
    if (!CONFIG.GOOGLE_CLIENT_ID) {
      showHint('config.js 의 GOOGLE_CLIENT_ID 를 채워 주세요.');
      return;
    }
    try {
      await waitForGoogle();
    } catch (error) {
      showHint('Google 로그인 스크립트를 불러오지 못했어요. 연결을 확인해 주세요.');
      return;
    }
    try {
      window.google.accounts.id.initialize({
        client_id: CONFIG.GOOGLE_CLIENT_ID,
        callback: onCredential,
        ux_mode: 'popup',
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      window.google.accounts.id.renderButton(dom['google-button'], {
        type: 'standard',
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        logo_alignment: 'left',
        locale: 'ko',
        width: 300,
      });
    } catch (error) {
      showHint('Google 로그인을 시작하지 못했어요. 새로고침해 주세요.');
    }
  }

  async function onCredential(googleResponse) {
    if (!googleResponse || !googleResponse.credential) return;
    showHint('');
    try {
      const response = await fetch(`${relayUrl()}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_token: googleResponse.credential }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(LOGIN_MESSAGES[data.detail] || data.detail || '로그인에 실패했어요.');
      }
      saveSession({ token: data.token, email: data.email, expiresAt: data.expires_at });
      enterApp();
      toast('로그인됐어요');
    } catch (error) {
      showHint(error.message || '로그인에 실패했어요.');
    }
  }

  /* ── 화면 전환 ────────────────────────────────────────── */
  function enterApp() {
    dom['login-screen'].hidden = true;
    dom['app-screen'].hidden = false;
    dom['me-email'].textContent = state.session.email || '';
    setTab(state.tab, { silent: true });
    loadOfficeReplies({ initial: true }).catch(handleError);
    loadFeed().catch(handleError);
    schedulePoll();
    startLabelTicker();
  }

  function setTab(tab, options = {}) {
    state.tab = tab === 'room' ? 'room' : 'office';
    dom['tab-btn-office'].classList.toggle('is-active', state.tab === 'office');
    dom['tab-btn-room'].classList.toggle('is-active', state.tab === 'room');
    dom['tab-btn-office'].setAttribute('aria-selected', String(state.tab === 'office'));
    dom['tab-btn-room'].setAttribute('aria-selected', String(state.tab === 'room'));
    dom['tab-office'].hidden = state.tab !== 'office';
    dom['tab-room'].hidden = state.tab !== 'room';
    try {
      sessionStorage.setItem(KEYS.tab, state.tab);
    } catch (error) { /* noop */ }

    if (!state.session || options.silent) return;
    if (state.tab === 'office') loadOfficeReplies().catch(handleError);
    else loadFeed().catch(handleError);
    schedulePoll();
  }

  function handleError(error) {
    if (!error || error.message === 'unauthorized') return;
    toast(error.message, 'error');
  }

  /* ── 제미나이 즉시 응답 확인 ───────────────────────── */
  function clearQuickRefresh() {
    state.quickTimers.forEach((timer) => clearTimeout(timer));
    state.quickTimers = [];
  }

  function scheduleQuickRefresh() {
    clearQuickRefresh();
    QUICK_REFRESH_MS.forEach((delay) => {
      state.quickTimers.push(
        setTimeout(() => {
          if (!state.session) return;
          const load = state.tab === 'office' ? loadOfficeReplies : loadFeed;
          load().catch(() => {});
        }, delay)
      );
    });
  }

  /* ── 폴링 ─────────────────────────────────────────────── */
  function schedulePoll() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = null;
    if (!state.session || document.hidden) return;
    const delay = state.tab === 'office' ? POLL_OFFICE_MS : POLL_ROOM_MS;
    state.pollTimer = setTimeout(async () => {
      try {
        if (state.tab === 'office') await loadOfficeReplies();
        else await loadFeed();
      } catch (error) {
        handleError(error);
      }
      schedulePoll();
    }, delay);
  }

  /* ── 탭 1 · 비서실 지시 ───────────────────────────────── */
  async function loadOfficeReplies(options = {}) {
    if (!state.session) return;
    const query = options.initial ? '?limit=20' : '?unacked_only=true&limit=50';
    const [replyData, feedData] = await Promise.all([
      api(`/api/muse-chat/replies${query}`),
      api('/api/agent-chat/feed?limit=100'),
    ]);
    const toAck = [];
    // 1회 질문(회의가 아닌 항목)은 대기 중이어도 지시 내역에 보이게 한다.
    (feedData.items || []).forEach((item) => {
      if (item && item.id && !item.meeting_id) state.office.set(item.id, item);
    });
    (replyData.items || []).forEach((item) => {
      if (!item || !item.id || item.meeting_id) return; // 회의 턴은 채팅방에서만
      state.office.set(item.id, item);
      if (!item.acked) toAck.push(item.id);
    });
    renderOffice();
    if (toAck.length) {
      try {
        await api('/api/muse-chat/ack', { method: 'POST', body: { ids: toAck } });
      } catch (error) {
        handleError(error);
      }
    }
  }

  function renderOffice() {
    const items = [...state.office.values()].sort((a, b) =>
      String(a.created_at).localeCompare(String(b.created_at))
    );
    dom['office-list'].textContent = '';
    items.forEach((item) => dom['office-list'].appendChild(officeCard(item)));
    dom['office-empty'].hidden = items.length > 0;
  }

  function officeCard(item) {
    const card = el('article', 'office-card');
    const head = el('div', 'office-card-head');
    const target = agentForKey(item.source);
    head.appendChild(el('span', `tag tag-${target}`, AGENTS[target].name));
    head.appendChild(el('span', 'time', formatTime(item.created_at)));
    card.appendChild(head);
    card.appendChild(el('p', 'office-message', item.message));

    if (item.status === 'done' && item.reply) {
      const answer = el('div', `office-answer answer-${target}`);
      answer.appendChild(el('span', 'office-answer-name', `${AGENTS[target].name} 답변`));
      answer.appendChild(el('p', 'office-reply', item.reply));
      answer.appendChild(el('span', 'time', formatTime(item.replied_at)));
      card.appendChild(answer);
    } else {
      card.appendChild(el('p', 'status', '답변을 기다려요'));
    }
    return card;
  }

  async function sendOffice() {
    const text = dom['office-input'].value.trim();
    if (!text || state.busy) return;
    state.busy = true;
    dom['office-send'].disabled = true;
    try {
      const data = await api('/api/muse-chat/send', {
        method: 'POST',
        body: { message: text, target: state.officeTarget, meeting_turns: 1 },
      });
      state.office.set(data.item.id, data.item);
      dom['office-input'].value = '';
      renderOffice();
      schedulePoll();
      if (data.auto_answered || state.officeTarget === 'gemini') scheduleQuickRefresh();
    } catch (error) {
      handleError(error);
    } finally {
      state.busy = false;
      dom['office-send'].disabled = false;
    }
  }

  /* ── 탭 2 · 결론·결정 보드 ─────────────────────────────── */
  async function loadFeed() {
    if (!state.session) return;
    const data = await api('/api/agent-chat/feed?limit=200');
    state.feed = data.items || [];
    renderBoard();
  }

  function renderBoard() {
    const meetings = groupMeetings(state.feed);
    const singles = singleItems(state.feed);
    renderCategoryTabs(meetings);

    const visible =
      state.category === 'all'
        ? meetings
        : meetings.filter((meeting) => meeting.category === state.category);

    dom['chat-list'].textContent = '';
    if (singles.length) dom['chat-list'].appendChild(singleSection(singles));
    visible.forEach((meeting) => dom['chat-list'].appendChild(meetingCard(meeting)));

    if (!visible.length && meetings.length) {
      dom['chat-list'].appendChild(
        el('p', 'board-note', '이 카테고리에는 회의가 아직 없어요. 「전체」로 돌아가면 다 보여요.')
      );
    }

    dom['chat-empty'].hidden = meetings.length > 0 || singles.length > 0;
    if (state.stickToBottom && state.category === 'all') {
      dom['chat-list'].scrollTop = 0;
    }
  }

  function renderCategoryTabs(meetings) {
    const counts = { all: meetings.length };
    meetings.forEach((meeting) => {
      counts[meeting.category] = (counts[meeting.category] || 0) + 1;
    });
    CATEGORY_TABS.forEach((key) => {
      const button = dom['cat-tabs'].querySelector(`.cat-tab[data-cat="${key}"]`);
      if (!button) return;
      const meta = CATEGORIES[key] || CATEGORIES.all;
      button.textContent = `${meta.emoji} ${meta.label}${counts[key] ? ` ${counts[key]}` : ''}`;
      button.classList.toggle('is-active', state.category === key);
      button.setAttribute('aria-selected', String(state.category === key));
    });
  }

  function singleSection(singles) {
    const section = el('section', 'single-section');
    const head = el('button', 'single-toggle ghost-btn', '');
    head.type = 'button';
    head.id = 'singles-toggle';
    const pending = singles.filter((item) => item.status === 'pending').length;
    head.textContent = `💬 1회 질문·답변 ${singles.length}건${
      pending ? ` · 답변 대기 ${pending}` : ''
    } ${state.singlesOpen ? '▴' : '▾'}`;
    head.setAttribute('aria-expanded', String(state.singlesOpen));
    section.appendChild(head);

    const list = el('div', 'single-list');
    list.id = 'single-list';
    list.hidden = !state.singlesOpen;
    if (state.singlesOpen) {
      singles.slice(0, 20).forEach((item) => list.appendChild(singleRow(item)));
    }
    section.appendChild(list);
    return section;
  }

  function singleRow(item) {
    const who = agentForKey(item.source);
    const row = el('article', 'single-row');
    const head = el('div', 'single-row-head');
    head.appendChild(el('span', `tag tag-${who}`, AGENTS[who].name));
    head.appendChild(el('span', 'time', formatTime(item.created_at)));
    row.appendChild(head);
    row.appendChild(el('p', 'single-question', clip(item.message, 160)));
    if (item.status === 'done' && item.reply) {
      row.appendChild(el('p', 'single-answer', clip(item.reply, 220)));
    } else {
      row.appendChild(el('p', 'status', '답변을 기다려요'));
    }
    return row;
  }

  function meetingStateText(meeting) {
    const parts = [];
    parts.push(meeting.stopped ? '종료됨' : meeting.active ? '진행 중' : '완료');
    parts.push(`회의 ${meeting.turn}/${meeting.maxLabel}`);
    if (meeting.unlimited) parts.push('무제한');
    else if (meeting.remaining > 0) parts.push(`${meeting.remaining}턴 남음`);
    if (meeting.mode === 'gemini_muse') parts.push('⚡ 실시간 핑퐁');
    parts.push(meeting.intervalLabel);
    if (meeting.feedbackCount) parts.push(`📣 팀장 ${meeting.feedbackCount}`);
    const waiting = dueInSeconds(meeting);
    if (meeting.active && meeting.awaiting && waiting !== null) {
      parts.push(`다음 발언 ${clockLabel(waiting)} 후`);
    }
    return parts.join(' · ');
  }

  function dueInSeconds(meeting) {
    if (!meeting.dueAt) return null;
    return Math.max(0, (meeting.dueAt - Date.now()) / 1000);
  }

  function meetingCard(meeting) {
    const card = el('article', 'decision-card');
    card.dataset.meeting = meeting.id;

    const head = el('div', 'decision-head');
    const meta = CATEGORIES[meeting.category] || CATEGORIES.general;
    head.appendChild(el('span', `cat-badge cat-${meeting.category}`, `${meta.emoji} ${meta.label}`));
    const status = el('span', 'decision-state', meetingStateText(meeting));
    status.dataset.stateFor = meeting.id;
    if (meeting.active) status.classList.add('is-live');
    else if (meeting.stopped) status.classList.add('is-stopped');
    head.appendChild(status);
    card.appendChild(head);

    card.appendChild(el('h3', 'decision-topic', meeting.topic));

    if (meeting.conclusion) {
      const box = el('div', 'decision-conclusion');
      box.appendChild(
        el('span', 'conclusion-label', `📌 핵심 결론${meeting.conclusionTurn ? ` · ${meeting.conclusionTurn}턴` : ''}`)
      );
      box.appendChild(el('p', 'conclusion-text', meeting.conclusion));
      card.appendChild(box);
    } else {
      card.appendChild(
        el(
          'p',
          'decision-progress',
          meeting.active ? '⏳ 아직 결론이 없어요 — 첫 발언을 기다리는 중이에요.' : '결론 없이 끝난 회의예요.'
        )
      );
    }

    if (meeting.voices.length) {
      const list = el('ul', 'voice-list');
      meeting.voices.forEach((voice) => {
        const item = el('li', `voice voice-${voice.who}`);
        item.appendChild(el('span', 'voice-name', `${AGENTS[voice.who].emoji} ${AGENTS[voice.who].name}`));
        item.appendChild(el('span', 'voice-text', voice.text));
        list.appendChild(item);
      });
      card.appendChild(list);
    }

    // 📣 팀장(피클) 중간 피드백 — 턴을 차지하지 않는 별도 줄(최근 2건).
    if (meeting.feedback.length) {
      const box = el('div', 'decision-feedback');
      box.appendChild(
        el('span', 'feedback-label', `📣 팀장 피드백 ${meeting.feedbackCount}건`)
      );
      meeting.feedback.slice(-2).forEach((entry) => {
        box.appendChild(
          el(
            'p',
            'feedback-line',
            entry.turn ? `${entry.turn}턴 무렵 · ${entry.text}` : entry.text
          )
        );
      });
      card.appendChild(box);
    }

    const foot = el('div', 'decision-foot');
    const open = state.expanded.has(meeting.id);
    const toggle = el(
      'button',
      'ghost-btn transcript-toggle',
      `${open ? '대화 접기' : '대화 전체 보기'} (${meeting.turnCount}턴)${open ? ' ▴' : ' ▾'}`
    );
    toggle.type = 'button';
    toggle.dataset.toggle = meeting.id;
    toggle.setAttribute('aria-expanded', String(open));
    foot.appendChild(toggle);

    if (meeting.active) {
      const stop = el('button', 'stop-btn', '🛑 회의 종료');
      stop.type = 'button';
      stop.dataset.stop = meeting.id;
      foot.appendChild(stop);
    }
    card.appendChild(foot);

    const transcript = el('div', 'card-transcript');
    transcript.hidden = !open;
    if (open) {
      buildMessages(meeting.turns).forEach((message) => transcript.appendChild(renderMessage(message)));
    }
    card.appendChild(transcript);
    return card;
  }

  function renderMessage(message) {
    if (message.kind === 'badge') {
      const wrap = el('div', 'badge-row');
      const badge = el('span', `badge${message.stopped ? ' badge-stopped' : ''}`, message.text);
      wrap.appendChild(badge);
      if (message.pending) wrap.appendChild(el('span', 'status', '다음 답변을 기다려요'));
      return wrap;
    }

    if (message.kind === 'feedback') {
      const who = agentForKey(message.who || 'pickle');
      const row = el('div', `msg ${who} msg-feedback`);
      row.appendChild(el('span', `avatar avatar-${who}`, '📣'));
      const wrap = el('div', 'bubble-wrap');
      wrap.appendChild(
        el(
          'span',
          'name',
          `팀장 피드백 · ${AGENTS[who].name}${message.turn ? ` · ${message.turn}턴 무렵` : ''}`
        )
      );
      wrap.appendChild(el('div', `bubble bubble-${who} bubble-feedback`, message.text));
      wrap.appendChild(el('span', 'time', formatTime(message.at)));
      row.appendChild(wrap);
      return row;
    }

    if (message.kind === 'me') {
      const row = el('div', 'msg me');
      const wrap = el('div', 'bubble-wrap');
      const bubble = el('div', 'bubble bubble-me', message.text);
      wrap.appendChild(bubble);
      if (message.pending) wrap.appendChild(el('p', 'status', '다음 답변을 기다려요'));
      wrap.appendChild(el('span', 'time time-right', formatTime(message.at)));
      row.appendChild(wrap);
      row.appendChild(el('span', 'avatar avatar-me', AGENTS.me.emoji));
      return row;
    }

    const who = agentForKey(message.who);
    const row = el('div', `msg ${who}`);
    row.appendChild(el('span', `avatar avatar-${who}`, AGENTS[who].emoji));
    const wrap = el('div', 'bubble-wrap');
    wrap.appendChild(el('span', 'name', AGENTS[who].name));
    wrap.appendChild(el('div', `bubble bubble-${who}`, message.text));
    wrap.appendChild(el('span', 'time', formatTime(message.at)));
    row.appendChild(wrap);
    return row;
  }

  /* 진행 중 카드의 "다음 발언 m:ss 후" 만 주기적으로 새로 쓴다. */
  function startLabelTicker() {
    stopLabelTicker();
    state.labelTimer = setInterval(() => {
      if (!state.session || document.hidden) return;
      const meetings = groupMeetings(state.feed);
      meetings.forEach((meeting) => {
        const node = dom['chat-list'].querySelector(
          `[data-state-for="${meeting.id}"]`
        );
        if (!node) return;
        const next = meetingStateText(meeting);
        if (node.textContent !== next) node.textContent = next;
      });
    }, LABEL_TICK_MS);
  }

  function stopLabelTicker() {
    if (state.labelTimer) clearInterval(state.labelTimer);
    state.labelTimer = null;
  }

  async function stopMeeting(meetingId) {
    if (state.stopping) return;
    state.stopping = true;
    try {
      await api(`/api/muse-chat/meetings/${encodeURIComponent(meetingId)}/stop`, {
        method: 'POST',
      });
      toast('회의를 종료했어요');
      await loadFeed();
    } catch (error) {
      handleError(error);
    } finally {
      state.stopping = false;
    }
  }

  function toggleTranscript(meetingId) {
    if (state.expanded.has(meetingId)) state.expanded.delete(meetingId);
    else state.expanded.add(meetingId);
    renderBoard();
  }

  function applyModeRows() {
    const meeting = state.chatMode === 'meeting';
    dom['turns-row'].hidden = !meeting;
    dom['interval-row'].hidden = !meeting;
    dom['members-row'].hidden = !meeting;
    dom['chat-target-row'].hidden = meeting;
  }

  /* 작성 폼 접기 — 보드가 화면을 더 쓰게 한다. 접힌 채로는 현재 선택만 한 줄로 보인다. */
  function applyComposerState() {
    const open = state.composerOpen;
    dom['composer-settings'].hidden = !open;
    dom['composer-hide'].hidden = !open;
    dom['composer-summary'].hidden = open;
    dom['composer-hide'].setAttribute('aria-expanded', String(open));
    if (!open) {
      const meeting = state.chatMode === 'meeting';
      const who = (AGENTS[state.chatTarget] || AGENTS.gemini).name;
      const members = MEMBERS[state.meetingMembers] || MEMBERS[DEFAULT_MEMBERS];
      dom['composer-summary'].textContent = meeting
        ? `⚙️ 🤝 ${members.label} · ${turnsChoiceLabel(state.chatTurns)} · ${intervalLabel(
            state.chatInterval
          )} — 설정 열기`
        : `⚙️ 💬 ${who}에게 1회 질문 — 설정 열기`;
    } else {
      dom['composer-summary'].textContent = '';
    }
  }

  function setComposerOpen(open) {
    state.composerOpen = Boolean(open);
    try {
      sessionStorage.setItem(KEYS.composer, state.composerOpen ? '1' : '0');
    } catch (error) { /* noop */ }
    applyComposerState();
  }

  function updateChatPlaceholder() {
    if (state.chatMode === 'meeting') {
      const members = MEMBERS[state.meetingMembers] || MEMBERS[DEFAULT_MEMBERS];
      dom['chat-input'].placeholder = `${members.who} ${turnsChoiceLabel(state.chatTurns)} · ${
        intervalLabel(state.chatInterval)
      } 자동 회의 주제를 입력하세요`;
    } else {
      const who = (AGENTS[state.chatTarget] || AGENTS.gemini).name;
      dom['chat-input'].placeholder = `${who}에게 1회 질문을 입력하세요`;
    }
    applyComposerState();
  }

  async function sendChat() {
    const text = dom['chat-input'].value.trim();
    if (!text || state.busy) return;
    state.busy = true;
    dom['chat-send'].disabled = true;
    try {
      const meeting = state.chatMode === 'meeting';
      const body = {
        message: text,
        meeting_turns: meeting ? state.chatTurns : 1,
      };
      if (meeting) {
        body.meeting_mode = state.meetingMembers;
        body.turn_interval_sec = state.chatInterval;
      } else {
        body.target = state.chatTarget;
      }

      const data = await api('/api/muse-chat/send', { method: 'POST', body });
      dom['chat-input'].value = '';
      state.stickToBottom = true;
      if (meeting && data.meeting) {
        state.expanded.delete(data.meeting.id);
        state.category = 'all';
        const allButton = dom['cat-tabs'].querySelector('.cat-tab[data-cat="all"]');
        if (allButton) allButton.classList.add('is-active');
        try {
          sessionStorage.setItem(KEYS.category, state.category);
        } catch (error) { /* noop */ }
      }
      await loadFeed();
      schedulePoll();
      if (data.auto_answered || meeting) scheduleQuickRefresh();
    } catch (error) {
      handleError(error);
    } finally {
      state.busy = false;
      dom['chat-send'].disabled = false;
    }
  }

  /* ── 이벤트 ───────────────────────────────────────────── */
  function setActivePill(container, button) {
    [...container.querySelectorAll('.pill')].forEach((pill) => {
      pill.classList.toggle('is-active', pill === button);
    });
  }

  function bind() {
    dom['logout-btn'].addEventListener('click', () => signOut('로그아웃됐어요.'));

    dom['tab-btn-office'].addEventListener('click', () => setTab('office'));
    dom['tab-btn-room'].addEventListener('click', () => setTab('room'));

    dom['target-pills'].addEventListener('click', (event) => {
      const button = event.target.closest('.pill[data-target]');
      if (!button) return;
      state.officeTarget = button.dataset.target;
      setActivePill(dom['target-pills'], button);
      try {
        sessionStorage.setItem(KEYS.target, state.officeTarget);
      } catch (error) { /* noop */ }
    });

    dom['chat-target-pills'].addEventListener('click', (event) => {
      const button = event.target.closest('.pill[data-target]');
      if (!button) return;
      state.chatTarget = button.dataset.target;
      setActivePill(dom['chat-target-pills'], button);
      try {
        sessionStorage.setItem(KEYS.chatTarget, state.chatTarget);
      } catch (error) { /* noop */ }
      updateChatPlaceholder();
    });

    dom['members-pills'].addEventListener('click', (event) => {
      const button = event.target.closest('.pill[data-members]');
      if (!button) return;
      state.meetingMembers = MEMBERS[button.dataset.members]
        ? button.dataset.members
        : DEFAULT_MEMBERS;
      setActivePill(dom['members-pills'], button);
      try {
        sessionStorage.setItem(KEYS.members, state.meetingMembers);
      } catch (error) { /* noop */ }
      updateChatPlaceholder();
    });

    dom['office-send'].addEventListener('click', sendOffice);
    dom['office-input'].addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') sendOffice();
    });

    dom['composer-hide'].addEventListener('click', () => setComposerOpen(false));
    dom['composer-summary'].addEventListener('click', () => setComposerOpen(true));

    dom['mode-pills'].addEventListener('click', (event) => {
      const button = event.target.closest('.pill[data-mode]');
      if (!button) return;
      state.chatMode = button.dataset.mode;
      setActivePill(dom['mode-pills'], button);
      applyModeRows();
      try {
        sessionStorage.setItem(KEYS.mode, state.chatMode);
      } catch (error) { /* noop */ }
      updateChatPlaceholder();
    });

    dom['turns-pills'].addEventListener('click', (event) => {
      const button = event.target.closest('.pill[data-turns]');
      if (!button) return;
      const choice = Number(button.dataset.turns);
      state.chatTurns = TURN_CHOICES.includes(choice) ? choice : 4;
      setActivePill(dom['turns-pills'], button);
      try {
        sessionStorage.setItem(KEYS.turns, String(state.chatTurns));
      } catch (error) { /* noop */ }
      updateChatPlaceholder();
    });

    dom['interval-pills'].addEventListener('click', (event) => {
      const button = event.target.closest('.pill[data-interval]');
      if (!button) return;
      const choice = Number(button.dataset.interval);
      state.chatInterval = INTERVALS.includes(choice) ? choice : 0;
      setActivePill(dom['interval-pills'], button);
      try {
        sessionStorage.setItem(KEYS.interval, String(state.chatInterval));
      } catch (error) { /* noop */ }
      updateChatPlaceholder();
    });

    dom['chat-send'].addEventListener('click', sendChat);
    dom['chat-input'].addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') sendChat();
    });

    dom['cat-tabs'].addEventListener('click', (event) => {
      const button = event.target.closest('.cat-tab[data-cat]');
      if (!button) return;
      state.category = CATEGORY_TABS.includes(button.dataset.cat) ? button.dataset.cat : 'all';
      try {
        sessionStorage.setItem(KEYS.category, state.category);
      } catch (error) { /* noop */ }
      renderBoard();
    });

    dom['chat-list'].addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-toggle]');
      if (toggle) {
        toggleTranscript(toggle.dataset.toggle);
        return;
      }
      const stop = event.target.closest('[data-stop]');
      if (stop) {
        stopMeeting(stop.dataset.stop);
        return;
      }
      const singles = event.target.closest('#singles-toggle');
      if (singles) {
        state.singlesOpen = !state.singlesOpen;
        try {
          sessionStorage.setItem(KEYS.singles, state.singlesOpen ? '1' : '0');
        } catch (error) { /* noop */ }
        renderBoard();
      }
    });

    dom['chat-list'].addEventListener('scroll', () => {
      state.stickToBottom = dom['chat-list'].scrollTop < 40;
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (state.pollTimer) clearTimeout(state.pollTimer);
        state.pollTimer = null;
      } else {
        schedulePoll();
        if (state.session) {
          if (state.tab === 'office') loadOfficeReplies().catch(handleError);
          else loadFeed().catch(handleError);
        }
      }
    });
  }

  function restorePreferences() {
    try {
      const tab = sessionStorage.getItem(KEYS.tab);
      if (tab === 'room' || tab === 'office') state.tab = tab;
      const mode = sessionStorage.getItem(KEYS.mode);
      if (mode === 'meeting' || mode === 'single') state.chatMode = mode;
      const rawTurns = sessionStorage.getItem(KEYS.turns);
      const turns = rawTurns === null ? NaN : Number(rawTurns);
      if (TURN_CHOICES.includes(turns)) state.chatTurns = turns;
      const rawInterval = sessionStorage.getItem(KEYS.interval);
      const interval = rawInterval === null ? NaN : Number(rawInterval);
      if (INTERVALS.includes(interval)) state.chatInterval = interval;
      const category = sessionStorage.getItem(KEYS.category);
      if (CATEGORY_TABS.includes(category)) state.category = category;
      state.singlesOpen = sessionStorage.getItem(KEYS.singles) === '1';
      state.composerOpen = sessionStorage.getItem(KEYS.composer) !== '0';
      const officeTarget = sessionStorage.getItem(KEYS.target);
      if (TARGETS.includes(officeTarget)) state.officeTarget = officeTarget;
      const chatTarget = sessionStorage.getItem(KEYS.chatTarget);
      if (TARGETS.includes(chatTarget)) state.chatTarget = chatTarget;
      const members = sessionStorage.getItem(KEYS.members);
      if (MEMBERS[members]) state.meetingMembers = members;
    } catch (error) { /* noop */ }

    const turnsActive = dom['turns-pills'].querySelector(`.pill[data-turns="${state.chatTurns}"]`);
    if (turnsActive) setActivePill(dom['turns-pills'], turnsActive);
    const intervalActive = dom['interval-pills'].querySelector(
      `.pill[data-interval="${state.chatInterval}"]`
    );
    if (intervalActive) setActivePill(dom['interval-pills'], intervalActive);
    const modeButton = dom['mode-pills'].querySelector(`.pill[data-mode="${state.chatMode}"]`);
    if (modeButton) setActivePill(dom['mode-pills'], modeButton);
    const officeTargetButton = dom['target-pills'].querySelector(
      `.pill[data-target="${state.officeTarget}"]`
    );
    if (officeTargetButton) setActivePill(dom['target-pills'], officeTargetButton);
    const chatTargetButton = dom['chat-target-pills'].querySelector(
      `.pill[data-target="${state.chatTarget}"]`
    );
    if (chatTargetButton) setActivePill(dom['chat-target-pills'], chatTargetButton);
    const membersButton = dom['members-pills'].querySelector(
      `.pill[data-members="${state.meetingMembers}"]`
    );
    if (membersButton) setActivePill(dom['members-pills'], membersButton);

    applyModeRows();
    updateChatPlaceholder();
    renderCategoryTabs([]);  }

  /* ── 시작 ─────────────────────────────────────────────── */
  restorePreferences();
  bind();

  if (!relayUrl()) {
    showHint('config.js 의 RELAY_URL 을 채워 주세요.');
  } else if (!CONFIG.GOOGLE_CLIENT_ID) {
    showHint('config.js 의 GOOGLE_CLIENT_ID 를 채워 주세요.');
  }

  const saved = readSession();
  if (saved) {
    state.session = saved;
    enterApp();
  } else {
    setupGoogle();
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
}
