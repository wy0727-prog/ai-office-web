'use strict';

/* ────────────────────────────────────────────────────────────────
 * AI 비서실 대시보드 (정적 페이지)
 *  · 로그인: Google ID 토큰 → 릴레이가 24시간 세션 토큰 발급
 *  · 세션 토큰은 sessionStorage 에만 저장, 401 이면 로그아웃 화면
 *  · 탭 1 비서실 지시: 대상 선택 → 1회 질문 · 25초 폴링 · 화면에 뜨면 즉시 ack
 *  · 탭 2 에이전트 채팅방: 28초마다 feed 동기화 · 말풍선 · 정리/되돌리기
 *  · ✨ 제미나이는 서버가 직접 답하므로(즉시 응답) 송신 직후 몇 초만 더 확인
 * ──────────────────────────────────────────────────────────────── */

const CONFIG = (typeof window !== 'undefined' && window.AI_OFFICE_CONFIG) || {};

const KEYS = {
  session: 'ai_office_session',
  mode: 'ai_office_chat_mode',
  turns: 'ai_office_chat_turns',
  tab: 'ai_office_tab',
  target: 'ai_office_target',
  chatTarget: 'ai_office_chat_target',
  members: 'ai_office_meeting_members',
};

const POLL_OFFICE_MS = 25_000;
const POLL_ROOM_MS = 28_000;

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
  pickle_gemini: { label: '피클 + 제미나이', who: '피클 · 제미나이' },
  all: { label: '전체 3인', who: '제미나이 · 피클 · 뮤즈' },
  muse_pickle: { label: '피클 + 뮤즈', who: '뮤즈 · 피클' },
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

/** `[자동 회의 2/4] 주제` 머리말을 떼고 {turn, max, body} 로 돌려준다. */
function parseMeeting(message) {
  const text = typeof message === 'string' ? message : '';
  const match = /^\[자동 회의 (\d+)\/(\d+)\]\s*([\s\S]*)$/.exec(text);
  if (!match) return { turn: null, max: null, body: text };
  return { turn: Number(match[1]), max: Number(match[2]), body: match[3].trim() };
}

/** source → 말하는 사람 키 */
function agentForKey(source) {
  if (source === 'gemini') return 'gemini';
  return source === 'pickle' ? 'pickle' : 'muse';
}

function agentLabel(source) {
  return (AGENTS[agentForKey(source)] || AGENTS.muse).name;
}

/** 릴레이 항목 배열 → 화면에 그릴 대화 블록 배열 */
function buildMessages(items) {
  const out = [];
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (!item || !item.id) return;
    const parsed = parseMeeting(item.message);
    const turn = parsed.turn || Number(item.turn_index) || 1;
    const max = parsed.max || Number(item.max_turns) || 1;
    const inMeeting = Boolean(item.meeting_id) && turn >= 2;
    const pending = item.status !== 'done';

    if (inMeeting) {
      out.push({
        kind: 'badge',
        id: `${item.id}:badge`,
        text: `🤝 회의 ${turn}/${max} · ${agentLabel(item.source)}에게 ${
          pending ? '전달 중' : '전달 완료'
        }`,
        at: item.created_at,
        pending,
      });
    } else {
      out.push({
        kind: 'me',
        id: item.id,
        text: parsed.body || item.message || '',
        at: item.created_at,
        pending,
        max,
      });
    }

    if (!pending && item.reply) {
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

/** UTC ISO → HH:MM (기기 시간대) */
function formatTime(iso) {
  if (!iso) return '';
  const normalised = /Z$|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`;
  const date = new Date(normalised);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseMeeting, buildMessages, formatTime, agentLabel, agentForKey };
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
    meetingMembers: 'pickle_gemini',
    chatMode: 'single',
    chatTurns: 4,
    office: new Map(),
    feed: [],
    collapsed: false,
    stickToBottom: true,
    pollTimer: null,
    quickTimers: [],
    busy: false,
  };

  const dom = {};
  ['login-screen', 'login-hint', 'google-button', 'app-screen', 'me-email', 'logout-btn',
   'tab-btn-office', 'tab-btn-room', 'tab-office', 'tab-room', 'target-pills',
   'office-input', 'office-send', 'office-poll', 'office-list', 'office-empty',
   'chat-sync', 'chat-list', 'chat-empty', 'chat-collapse', 'chat-restore',
   'mode-pills', 'turns-pills', 'turns-row', 'members-pills', 'members-row',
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
    clearQuickRefresh();
    state.office.clear();
    state.feed = [];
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

  /* ── 탭 2 · 에이전트 채팅방 ───────────────────────────── */
  async function loadFeed() {
    if (!state.session) return;
    const data = await api('/api/agent-chat/feed?limit=200');
    state.feed = data.items || [];
    renderRoom();
  }

  function renderRoom() {
    const messages = buildMessages(state.feed);
    dom['chat-list'].textContent = '';

    let visible = messages;
    if (state.collapsed && messages.length > 3) {
      visible = messages.slice(-2);
      dom['chat-list'].appendChild(
        el('p', 'collapsed-note', `이전 대화 ${messages.length - 2}개는 접혀 있어요`)
      );
    }
    visible.forEach((message) => dom['chat-list'].appendChild(renderMessage(message)));

    dom['chat-empty'].hidden = messages.length > 0;
    dom['chat-collapse'].hidden = state.collapsed;
    dom['chat-restore'].hidden = !state.collapsed;

    if (state.stickToBottom) {
      dom['chat-list'].scrollTop = dom['chat-list'].scrollHeight;
    }
  }

  function renderMessage(message) {
    if (message.kind === 'badge') {
      const wrap = el('div', 'badge-row');
      wrap.appendChild(el('span', 'badge', message.text));
      if (message.pending) wrap.appendChild(el('span', 'status', '다음 답변을 기다려요'));
      return wrap;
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

  function applyModeRows() {
    const meeting = state.chatMode === 'meeting';
    dom['turns-row'].hidden = !meeting;
    dom['members-row'].hidden = !meeting;
    dom['chat-target-row'].hidden = meeting;
  }

  function updateChatPlaceholder() {
    if (state.chatMode === 'meeting') {
      const members = MEMBERS[state.meetingMembers] || MEMBERS.pickle_gemini;
      dom['chat-input'].placeholder = `${members.who} ${state.chatTurns}턴 자동 회의 주제를 입력하세요`;
    } else {
      const who = (AGENTS[state.chatTarget] || AGENTS.gemini).name;
      dom['chat-input'].placeholder = `${who}에게 1회 질문을 입력하세요`;
    }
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
      if (meeting) body.meeting_mode = state.meetingMembers;
      else body.target = state.chatTarget;

      const data = await api('/api/muse-chat/send', { method: 'POST', body });
      dom['chat-input'].value = '';
      state.stickToBottom = true;
      state.collapsed = false;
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
        : 'pickle_gemini';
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
      if (state.stickToBottom) {
        dom['chat-list'].scrollTop = dom['chat-list'].scrollHeight;
      }
    });

    dom['turns-pills'].addEventListener('click', (event) => {
      const button = event.target.closest('.pill[data-turns]');
      if (!button) return;
      state.chatTurns = Number(button.dataset.turns) || 4;
      setActivePill(dom['turns-pills'], button);
      try {
        sessionStorage.setItem(KEYS.turns, String(state.chatTurns));
      } catch (error) { /* noop */ }
      updateChatPlaceholder();
      if (state.stickToBottom) {
        dom['chat-list'].scrollTop = dom['chat-list'].scrollHeight;
      }
    });

    dom['chat-send'].addEventListener('click', sendChat);
    dom['chat-input'].addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') sendChat();
    });

    dom['chat-collapse'].addEventListener('click', () => {
      state.collapsed = true;
      renderRoom();
    });
    dom['chat-restore'].addEventListener('click', () => {
      state.collapsed = false;
      renderRoom();
    });

    dom['chat-list'].addEventListener('scroll', () => {
      const node = dom['chat-list'];
      state.stickToBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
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
      const turns = Number(sessionStorage.getItem(KEYS.turns));
      if ([4, 6, 8].includes(turns)) state.chatTurns = turns;
      const officeTarget = sessionStorage.getItem(KEYS.target);
      if (TARGETS.includes(officeTarget)) state.officeTarget = officeTarget;
      const chatTarget = sessionStorage.getItem(KEYS.chatTarget);
      if (TARGETS.includes(chatTarget)) state.chatTarget = chatTarget;
      const members = sessionStorage.getItem(KEYS.members);
      if (MEMBERS[members]) state.meetingMembers = members;
    } catch (error) { /* noop */ }

    const turnsActive = dom['turns-pills'].querySelector(`.pill[data-turns="${state.chatTurns}"]`);
    if (turnsActive) setActivePill(dom['turns-pills'], turnsActive);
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
  }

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
