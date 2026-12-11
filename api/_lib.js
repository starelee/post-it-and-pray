'use strict';
/**
 * post-it-and-pray AI API — 공용 모듈 (api/_lib.js)
 *
 * Vercel Serverless Functions(api/*.js)가 함께 씁니다. 의존성 없이 Node 내장
 * fetch만으로 Supabase REST를 호출합니다. 이 파일은 Vercel 라우트에서 제외됩니다
 * (api/ 아래 `_`로 시작하는 파일은 엔드포인트가 되지 않음).
 *
 * 비밀값은 여기에 없습니다. SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY /
 * POSTIT_USER_ID / POSTIT_API_KEY는 전부 환경 변수로만 읽습니다. 로그에도
 * 키 값을 남기지 않습니다.
 *
 * 데이터 규칙은 저장소의 SCHEMA.md와 script.js를 그대로 옮긴 것입니다.
 * - Store v2 한 덩어리: { version: 2, projects: [{ id, name, boards }],
 *   lupin: Task[], removed: string[] }가 Supabase postit_data 한 행
 *   (id = 유저 id)의 data 컬럼에 통째로 저장됩니다.
 * - 모든 쓰기는 read-modify-write + 낙관적 동시성입니다. 읽은 행의
 *   updated_at과 같은 경우에만 쓰고, 다르면 409를 돌려줍니다.
 * - scheduledDate는 "그날 하겠다"는 수행 예정일이고, deadline(마감일)과
 *   별개입니다. 섞지 않습니다.
 * - 앱이 여는 순간 하는 정리(migrateArchive: done 스윕, 휴지통 7일 만료,
 *   lupin 지난 완료 삭제)는 API도 읽을 때 똑같이 적용해서, API가 보는
 *   모습과 앱이 보는 모습이 같게 합니다.
 */

const crypto = require('crypto');

const BOARD_IDS = ['today', 'waiting', 'someday', 'scheduled'];
const ALL_TASK_BOARDS = ['today', 'waiting', 'someday', 'scheduled', 'archive', 'lupin', 'trash'];
const LIVE_BOARDS = ['today', 'waiting', 'someday', 'scheduled', 'lupin'];
const TRASH_RESTORE_TARGETS = ['today', 'waiting', 'someday', 'scheduled', 'lupin', 'archive'];
const MEMO_MAX = 7; // 프로젝트마다 최대 개수(새로 적을 때만 막음)
const MEMO_PIN_MAX = 3; // 그중 핀 고정 최대 개수
const MEMO_TITLE_MAX = 40;
const MEMO_BODY_MAX = 2000;
const NOTE_MAX = 2000;
const TRASH_KEEP_DAYS = 7;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_PROJECT_ID = 'main';
const DEFAULT_PROJECT_NAME = '기본';
const PROJECT_NAME_MAX = 20;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ── 시간 (KST 기준; Vercel은 UTC라서 +09:00을 직접 계산) ──
function todayKst(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
// 하위 항목 완료 시각 — 앱의 nowKstIso와 같은 모양 "YYYY-MM-DDTHH:mm:ss+09:00"
function nowKstIso(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 19) + '+09:00';
}
function parseDateParts(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d, ms: dt.getTime() };
}
function isValidDateStr(s) {
  return parseDateParts(s) !== null;
}
// dateStr가 today로부터 며칠 뒤인지 (앱의 daysUntilDue와 같은 뜻, KST 날짜 기준)
function daysUntilDue(dateStr, today) {
  const a = parseDateParts(dateStr);
  const b = parseDateParts(today);
  if (!a || !b) return NaN;
  return Math.round((a.ms - b.ms) / 86400000);
}

// ── 환경 변수 / 인증 / HTTP ──
function getConfig() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, POSTIT_USER_ID } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !POSTIT_USER_ID) {
    throw new ApiError(500, 'server_misconfigured', 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / POSTIT_USER_ID 환경 변수가 필요합니다.');
  }
  return {
    supabaseUrl: SUPABASE_URL.replace(/\/$/, ''),
    serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
    userId: POSTIT_USER_ID,
  };
}

function requireAuth(req) {
  const key = process.env.POSTIT_API_KEY;
  if (!key) {
    throw new ApiError(500, 'server_misconfigured', 'POSTIT_API_KEY 환경 변수가 필요합니다.');
  }
  const header = req.headers.authorization || req.headers.Authorization || '';
  const m = /^Bearer\s+(.+)$/.exec(header);
  const given = m ? m[1].trim() : '';
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ApiError(401, 'unauthorized', 'API 키가 필요합니다. Authorization: Bearer <POSTIT_API_KEY>');
  }
}

function readBody(req) {
  if (req.body === undefined || req.body === null) return {};
  if (typeof req.body === 'string') {
    if (!req.body.trim()) return {};
    try {
      return JSON.parse(req.body);
    } catch (e) {
      throw new ApiError(400, 'invalid_json', '요청 본문이 올바른 JSON이 아닙니다.');
    }
  }
  if (typeof req.body === 'object') return req.body;
  throw new ApiError(400, 'invalid_json', '요청 본문이 올바른 JSON이 아닙니다.');
}

function requireMethod(req, res, methods) {
  if (!methods.includes(req.method)) {
    res.setHeader('Allow', methods.join(', '));
    throw new ApiError(405, 'method_not_allowed', methods.join(', ') + ' 방식만 지원합니다.');
  }
}

function sendJson(res, status, obj) {
  res.status(status).json(obj);
}
function sendOk(res, data) {
  sendJson(res, 200, { ok: true, ...data });
}
function sendError(res, err) {
  if (err instanceof ApiError) {
    sendJson(res, err.status, { ok: false, error: err.code, message: err.message });
  } else {
    sendJson(res, 500, { ok: false, error: 'internal_error', message: '서버 오류가 발생했습니다.' });
  }
}

// ── Supabase REST (service_role 키 — RLS를 우회하므로 POSTIT_USER_ID 행 하나로만 한정) ──
async function sbRequest(path, { method = 'GET', body } = {}) {
  const cfg = getConfig();
  let res;
  try {
    res = await fetch(cfg.supabaseUrl + path, {
      method,
      headers: {
        apikey: cfg.serviceRoleKey,
        Authorization: 'Bearer ' + cfg.serviceRoleKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(body !== undefined ? { Prefer: 'return=representation' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(502, 'supabase_error', 'Supabase에 연결하지 못했습니다.');
  }
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = null;
    }
  }
  if (!res.ok) {
    throw new ApiError(502, 'supabase_error', 'Supabase 오류가 발생했습니다. (HTTP ' + res.status + ')');
  }
  return json;
}

// postit_data 행 읽기. 없으면 null (아직 동기화한 적 없는 계정).
async function loadRow() {
  const cfg = getConfig();
  const rows = await sbRequest(
    '/rest/v1/postit_data?id=eq.' + encodeURIComponent(cfg.userId) + '&select=data,updated_at'
  );
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return { data: rows[0].data, updatedAt: rows[0].updated_at };
}

// Store 통째로 저장. expectedUpdatedAt이 null이면 행이 없는 경우라 insert,
// 있으면 그 값과 같은 경우에만 update하고, 0행이면 409(충돌).
async function saveRow(store, expectedUpdatedAt) {
  const cfg = getConfig();
  const newUpdatedAt = new Date().toISOString();
  const payload = { data: serializeStore(store), updated_at: newUpdatedAt };
  if (expectedUpdatedAt === null || expectedUpdatedAt === undefined) {
    await sbRequest('/rest/v1/postit_data', {
      method: 'POST',
      body: { id: cfg.userId, ...payload },
    });
    return newUpdatedAt;
  }
  const rows = await sbRequest(
    '/rest/v1/postit_data?id=eq.' + encodeURIComponent(cfg.userId) +
      '&updated_at=eq.' + encodeURIComponent(expectedUpdatedAt),
    { method: 'PATCH', body: payload }
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new ApiError(409, 'conflict', '다른 곳에서 데이터가 바뀌었습니다. 다시 읽고 시도해 주세요.');
  }
  return newUpdatedAt;
}

// 정규화된 Store + 읽은 행의 updated_at을 함께 돌려줍니다.
async function loadStore() {
  const today = todayKst();
  const row = await loadRow();
  if (!row) return { store: emptyStore(), rowUpdatedAt: null, today };
  return { store: normalizeStore(row.data, today), rowUpdatedAt: row.updatedAt, today };
}

// ── Store 정규화 (script.js의 normalize*/migrateArchive를 그대로 옮김) ──
// 앱이 모르는 필드는 버리지 않고 그대로 통과시킵니다. 앱이 다음에 열 때
// 자기 모양으로 정리하겠지만, API가 먼저 지워 버리지는 않습니다.

const KNOWN_TASK_FIELDS = new Set([
  'id', 'text', 'done', 'urgent', 'subtasks', 'scheduledDate', 'scheduledSetAt',
  'deadline', 'replyDate', 'waitingAt', 'note', 'from', 'order', 'group',
  'snoozedAt', 'snoozeKind', 'todaySlot', 'deletedAt', 'updatedAt', 'doneAt',
]);

function normalizeSubtask(raw) {
  const sub = {
    id: raw && typeof raw.id === 'number' ? raw.id : 0,
    text: raw && typeof raw.text === 'string' ? raw.text : '',
    done: !!(raw && raw.done),
  };
  if (sub.done && raw && typeof raw.doneAt === 'string' && raw.doneAt) sub.doneAt = raw.doneAt;
  return sub;
}

function normalizeTask(raw, today) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const k of Object.keys(raw)) {
    if (!KNOWN_TASK_FIELDS.has(k)) out[k] = raw[k]; // 모르는 필드는 그대로 통과
  }
  out.id = raw.id;
  out.text = typeof raw.text === 'string' ? raw.text : '';
  out.done = !!raw.done;
  out.urgent = !!raw.urgent;
  out.subtasks = Array.isArray(raw.subtasks) ? raw.subtasks.map(normalizeSubtask) : [];
  // 옛 이름(dueDate/dueSetAt)은 새 이름으로 바꿔 읽음. 새 이름이 있으면 그쪽이 우선.
  const legacyDate = typeof raw.dueDate === 'string' ? raw.dueDate : '';
  const legacySetAt = typeof raw.dueSetAt === 'string' ? raw.dueSetAt : '';
  const schedDate = (typeof raw.scheduledDate === 'string' && raw.scheduledDate) ? raw.scheduledDate : legacyDate;
  if (schedDate) out.scheduledDate = schedDate;
  const schedSetAt = (typeof raw.scheduledSetAt === 'string' && raw.scheduledSetAt) ? raw.scheduledSetAt : legacySetAt;
  if (schedSetAt) out.scheduledSetAt = schedSetAt;
  if (typeof raw.deadline === 'string' && isValidDateStr(raw.deadline)) out.deadline = raw.deadline;
  if (typeof raw.replyDate === 'string' && raw.replyDate) out.replyDate = raw.replyDate;
  if (typeof raw.waitingAt === 'string' && raw.waitingAt) out.waitingAt = raw.waitingAt;
  if (typeof raw.note === 'string' && raw.note.trim()) out.note = raw.note.slice(0, NOTE_MAX);
  if (typeof raw.from === 'string' && raw.from) out.from = raw.from;
  if (typeof raw.order === 'number' && isFinite(raw.order)) out.order = raw.order;
  if (typeof raw.group === 'number' && isFinite(raw.group)) out.group = raw.group;
  if (typeof raw.snoozedAt === 'string' && raw.snoozedAt) {
    out.snoozedAt = raw.snoozedAt;
    if (raw.snoozeKind === 'week' || raw.snoozeKind === 'rest') out.snoozeKind = raw.snoozeKind;
  }
  if (raw.todaySlot && raw.todaySlot.date === today && Number.isInteger(raw.todaySlot.index) && raw.todaySlot.index >= 0) {
    out.todaySlot = { date: raw.todaySlot.date, index: raw.todaySlot.index };
  }
  if (typeof raw.deletedAt === 'string' && raw.deletedAt) out.deletedAt = raw.deletedAt;
  if (typeof raw.updatedAt === 'number' && isFinite(raw.updatedAt)) out.updatedAt = raw.updatedAt;
  if (out.done) {
    // doneAt이 없는 옛 완료 항목은 오늘 날짜로 백필(스윕 유예가 영원히 안 끝나지 않게)
    out.doneAt = (typeof raw.doneAt === 'string' && raw.doneAt) ? raw.doneAt : today;
  }
  return out;
}

function normalizeMemos(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  list.forEach((m) => {
    if (!m || typeof m !== 'object' || typeof m.id !== 'number' || !isFinite(m.id) || seen.has(m.id)) return;
    const body = typeof m.body === 'string' ? m.body.slice(0, MEMO_BODY_MAX) : '';
    let title = typeof m.title === 'string' ? m.title.trim().slice(0, MEMO_TITLE_MAX) : '';
    if (!title) title = body.trim().split('\n')[0].slice(0, MEMO_TITLE_MAX);
    if (!title) return;
    seen.add(m.id);
    const memo = { id: m.id, title, body };
    if (m.pinned === true) memo.pinned = true;
    if (typeof m.updatedAt === 'number' && isFinite(m.updatedAt)) memo.updatedAt = m.updatedAt;
    out.push(memo);
  });
  // 핀이 3개를 넘으면 가장 최근에 바꾼 3개만 남기고 나머지는 핀만 해제(메모는 그대로)
  const pinned = out.filter((m) => m.pinned);
  if (pinned.length > MEMO_PIN_MAX) {
    pinned.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(MEMO_PIN_MAX).forEach((m) => { delete m.pinned; });
  }
  return out;
}

function emptyBoards() {
  return { today: [], waiting: [], someday: [], scheduled: [], archive: [], lupin: [], trash: [], memos: [] };
}

function emptyStore() {
  return {
    version: 2,
    projects: [{ id: DEFAULT_PROJECT_ID, name: DEFAULT_PROJECT_NAME, boards: emptyBoards() }],
    lupin: [],
    removed: [],
  };
}

function isValidProjectId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
}
function cleanProjectName(name) {
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, PROJECT_NAME_MAX);
}

// 앱이 열 때마다 하는 정리. 완료 스윕, waiting 완료 강제 해제,
// 다른 보드에 남은 replyDate/waitingAt 정리, 휴지통 7일 만료, lupin 지난 완료 삭제.
function migrateArchive(b, today) {
  function archiveOut(boardId, predicate) {
    const keep = [];
    b[boardId].forEach((t) => {
      if (t.done && predicate(t)) {
        t.from = boardId;
        delete t.group; // done으로 가면 묶음에서 빠짐
        b.archive.push(t);
      } else {
        keep.push(t);
      }
    });
    b[boardId] = keep;
  }
  archiveOut('today', (t) => t.doneAt !== today);
  archiveOut('scheduled', (t) => t.scheduledDate !== today || t.doneAt !== today);
  archiveOut('someday', () => true);
  b.waiting.forEach((t) => {
    t.done = false;
    delete t.doneAt;
  });
  ['today', 'scheduled', 'someday'].forEach((id) => {
    b[id].forEach((t) => { delete t.replyDate; delete t.waitingAt; });
  });
  b.trash = (b.trash || []).filter((t) => -daysUntilDue(t.deletedAt, today) <= TRASH_KEEP_DAYS);
  b.lupin = (b.lupin || []).filter((t) => !(t.done && t.doneAt !== today));
}

function normalizeBoards(data, today) {
  const src = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const result = {};
  BOARD_IDS.forEach((id) => {
    result[id] = (Array.isArray(src[id]) ? src[id] : []).map((t) => normalizeTask(t, today)).filter(Boolean);
  });
  result.archive = (Array.isArray(src.archive) ? src.archive : []).map((t) => normalizeTask(t, today)).filter(Boolean);
  result.lupin = (Array.isArray(src.lupin) ? src.lupin : []).map((t) => normalizeTask(t, today)).filter(Boolean);
  result.trash = (Array.isArray(src.trash) ? src.trash : []).map((t) => normalizeTask(t, today)).filter(Boolean);
  result.memos = normalizeMemos(src.memos);
  migrateArchive(result, today);
  return result;
}

function normalizeStore(data, today) {
  const raw = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const removed = Array.isArray(raw.removed)
    ? Array.from(new Set(raw.removed.filter(isValidProjectId))).slice(-50)
    : [];
  let list = [];
  let rawLupin;
  if (Array.isArray(raw.projects)) {
    const seen = new Set();
    raw.projects.forEach((p) => {
      if (!p || typeof p !== 'object' || !isValidProjectId(p.id) || seen.has(p.id) || removed.includes(p.id)) return;
      seen.add(p.id);
      list.push({
        id: p.id,
        name: cleanProjectName(p.name) || DEFAULT_PROJECT_NAME,
        boards: normalizeBoards(p.boards && typeof p.boards === 'object' ? p.boards : {}, today),
      });
    });
    rawLupin = raw.lupin;
  } else {
    // v1: boards 객체 하나 → '기본' 프로젝트 하나(루팡은 공통 쪽으로)
    list.push({ id: DEFAULT_PROJECT_ID, name: DEFAULT_PROJECT_NAME, boards: normalizeBoards(raw, today) });
    rawLupin = list[0].boards.lupin;
  }
  if (!list.length) list.push({ id: DEFAULT_PROJECT_ID, name: DEFAULT_PROJECT_NAME, boards: normalizeBoards({}, today) });
  list.forEach((p) => { p.boards.lupin = []; });
  const lupin = normalizeBoards({ lupin: Array.isArray(rawLupin) ? rawLupin : [] }, today).lupin;
  // 앱이 모르는 최상위 필드는 그대로 통과(다음 저장 때 함께 돌려줌)
  const extra = {};
  for (const k of Object.keys(raw)) {
    if (!['version', 'projects', 'lupin', 'removed'].includes(k)) extra[k] = raw[k];
  }
  return { version: 2, projects: list, lupin, removed, ...extra };
}

function stripLupin(boards) {
  const out = {};
  Object.keys(boards).forEach((k) => { if (k !== 'lupin') out[k] = boards[k]; });
  return out;
}

// 메모리에 있는 Store를 저장 모양으로. 프로젝트의 boards에는 lupin을 넣지 않음.
function serializeStore(store) {
  const { version, projects, lupin, removed, ...extra } = store;
  return {
    version: 2,
    projects: projects.map((p) => {
      const { boards, ...rest } = p;
      return { ...rest, boards: stripLupin(boards) };
    }),
    lupin,
    removed: (removed || []).slice(),
    ...extra,
  };
}

// ── 찾기 ──
function findTask(store, id, scope = {}) {
  const numId = Number(id);
  if (!Number.isFinite(numId)) return null;
  const projects = scope.projectId
    ? store.projects.filter((p) => p.id === scope.projectId)
    : store.projects;
  const boardIds = scope.boardId ? [scope.boardId] : ALL_TASK_BOARDS;
  for (const p of projects) {
    for (const b of boardIds) {
      if (b === 'lupin') continue; // 공통 루팡은 아래에서 따로
      const list = (p.boards && p.boards[b]) || [];
      const index = list.findIndex((t) => t.id === numId);
      if (index !== -1) {
        return { project: p, projectId: p.id, projectName: p.name, boardId: b, list, index, task: list[index] };
      }
    }
  }
  if (!scope.boardId || scope.boardId === 'lupin') {
    const list = store.lupin || [];
    const index = list.findIndex((t) => t.id === numId);
    if (index !== -1) {
      return { project: null, projectId: null, projectName: null, boardId: 'lupin', list, index, task: list[index] };
    }
  }
  return null;
}

function findMemo(store, id, projectId) {
  const numId = Number(id);
  if (!Number.isFinite(numId)) return null;
  const projects = projectId ? store.projects.filter((p) => p.id === projectId) : store.projects;
  for (const p of projects) {
    const list = (p.boards && p.boards.memos) || [];
    const index = list.findIndex((m) => m.id === numId);
    if (index !== -1) return { project: p, projectId: p.id, projectName: p.name, list, index, memo: list[index] };
  }
  return null;
}

function taskExists(store, id) {
  return findTask(store, id) !== null;
}

// ── 변경 감지(updatedAt 찍기 — 앱의 stampChangedTasks와 같은 규칙) ──
// 미루기(snoozedAt/snoozeKind)와 수행일 정한 날(scheduledSetAt)만으로는
// updatedAt을 올리지 않습니다. 나머지가 바뀌었을 때만 찍습니다.
function taskSig(task, boardId) {
  const { updatedAt, snoozedAt, snoozeKind, scheduledSetAt, ...rest } = task; // eslint-disable-line no-unused-vars
  return boardId + '|' + JSON.stringify(rest);
}
function stampIfChanged(task, boardId, beforeSig, prevScheduledDate, today) {
  if (taskSig(task, boardId) !== beforeSig) task.updatedAt = Date.now();
  if (task.scheduledDate && task.scheduledDate !== prevScheduledDate) task.scheduledSetAt = today;
  else if (!task.scheduledDate) delete task.scheduledSetAt;
}

// ── 묶음(group) ──
function groupMembers(project, gid) {
  const out = [];
  BOARD_IDS.forEach((b) => ((project.boards && project.boards[b]) || []).forEach((t) => {
    if (t.group === gid && !t.done) out.push({ boardId: b, task: t });
  }));
  return out;
}
function isGrouped(project, task) {
  return !!project && !task.done && typeof task.group === 'number' && groupMembers(project, task.group).length >= 2;
}
function cleanGroup(project, gid) {
  if (typeof gid !== 'number' || !project) return;
  if (groupMembers(project, gid).length >= 2) return;
  BOARD_IDS.forEach((b) => ((project.boards && project.boards[b]) || []).forEach((t) => {
    if (t.group === gid) delete t.group;
  }));
}
function ungroupTask(project, task) {
  const gid = task.group;
  delete task.group;
  cleanGroup(project, gid);
}

// 수동 순서(task.order)대로 정렬 — order가 없는 항목은 원래 순서를 지킨 채 맨 뒤로.
function sortByOrder(list, key) {
  const orderOf = (x) => {
    const t = key ? key(x) : x;
    return typeof t.order === 'number' ? t.order : Infinity;
  };
  return list
    .map((x, i) => ({ x, i, o: orderOf(x) }))
    .sort((a, b) => (a.o === b.o ? a.i - b.i : (a.o < b.o ? -1 : 1)))
    .map((e) => e.x);
}
function byDueDate(a, b) {
  return (a.scheduledDate || '').localeCompare(b.scheduledDate || '');
}
// 정렬된 목록에서 같은 묶음은 가장 앞에 나온 멤버 자리로 모아 붙임.
function clusterGroups(list, key) {
  const gOf = (x) => {
    const g = (key ? key(x) : x).group;
    return typeof g === 'number' ? g : null;
  };
  const out = [];
  const seen = new Set();
  list.forEach((x) => {
    const g = gOf(x);
    if (g === null) { out.push(x); return; }
    if (seen.has(g)) return;
    seen.add(g);
    list.forEach((y) => { if (gOf(y) === g) out.push(y); });
  });
  return out;
}
// gotta do 카드에 보이는 미완료 목록: today 미완료 + 수행일이 오늘인 scheduled 미완료.
function todayActiveTasks(store, project, today) {
  const items = ((project.boards && project.boards.today) || []).filter((t) => !t.done).map((t) => ({ task: t }))
    .concat(((project.boards && project.boards.scheduled) || [])
      .filter((t) => !t.done && t.scheduledDate === today).sort(byDueDate).map((t) => ({ task: t })));
  return clusterGroups(sortByOrder(items, (e) => e.task), (e) => e.task).map((e) => e.task);
}

// ── 변형 (script.js의 addTask/moveTaskCore/setDueDateCore/reviveTask/deleteTask/restoreFromTrash 규칙) ──

function resolveProject(store, projectId) {
  if (projectId) {
    const p = store.projects.find((x) => x.id === projectId);
    if (!p) throw new ApiError(404, 'project_not_found', '해당 프로젝트가 없습니다. (projectId: ' + projectId + ')');
    return p;
  }
  return store.projects[0];
}

function boardListOf(store, project, boardId) {
  if (boardId === 'lupin') return store.lupin;
  return (project.boards && project.boards[boardId]) || null;
}

function newTaskId(store) {
  let id = Date.now();
  while (taskExists(store, id)) id += 1;
  return id;
}

function buildSubtasks(inputs) {
  if (!Array.isArray(inputs)) return [];
  const base = Date.now();
  return inputs
    .map((s) => (typeof s === 'string' ? { text: s } : s))
    .filter((s) => s && typeof s.text === 'string' && s.text.trim())
    .map((s, i) => ({ id: base + i, text: s.text.trim(), done: false }));
}

function normalizeNoteInput(note) {
  if (typeof note !== 'string') return undefined;
  const trimmed = note.trim().slice(0, NOTE_MAX);
  return trimmed || undefined;
}

// 할 일 만들기 — 앱의 addTask와 같은 모양.
// scheduledDate를 주면 today/someday에서는 scheduled 보드로, waiting에서는
// replyDate로 들어갑니다. board가 'scheduled'면 scheduledDate가 필요합니다.
function createTask(store, input, today) {
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) throw new ApiError(400, 'invalid_request', 'text가 필요합니다.');
  const board = input.board || 'today';
  if (!LIVE_BOARDS.includes(board) && board !== 'scheduled') {
    throw new ApiError(400, 'invalid_request', 'board는 today, waiting, someday, scheduled, lupin 중 하나여야 합니다.');
  }
  const scheduledDate = input.scheduledDate || null;
  if (scheduledDate && !isValidDateStr(scheduledDate)) {
    throw new ApiError(400, 'invalid_request', 'scheduledDate는 YYYY-MM-DD 모양이어야 합니다.');
  }
  if (board === 'scheduled' && !scheduledDate) {
    throw new ApiError(400, 'invalid_request', 'scheduled 보드에 만들 때는 scheduledDate가 필요합니다.');
  }
  if (input.deadline && !isValidDateStr(input.deadline)) {
    throw new ApiError(400, 'invalid_request', 'deadline은 YYYY-MM-DD 모양이어야 합니다.');
  }
  if (board === 'waiting' && scheduledDate && scheduledDate < today) {
    throw new ApiError(400, 'invalid_request', '회신 예정일은 오늘 이전 날짜로 정할 수 없습니다.');
  }
  const project = board === 'lupin' ? null : resolveProject(store, input.projectId);
  const task = {
    id: newTaskId(store),
    text,
    done: false,
    urgent: !!input.urgent,
    subtasks: buildSubtasks(input.subtasks),
    updatedAt: Date.now(),
  };
  if (input.deadline) task.deadline = input.deadline;
  const note = normalizeNoteInput(input.note);
  if (note) task.note = note;
  let targetBoard = board;
  if (scheduledDate) {
    if (board === 'waiting') {
      task.replyDate = scheduledDate;
    } else {
      task.scheduledDate = scheduledDate;
      task.scheduledSetAt = today;
      // scheduled에 바로 만들 때는 날짜를 지우면 today로 돌아가게 from을 today로 둠
      // (앱은 scheduled에 직접 만들지 않음 — setDueDate로 올 때만 from이 생김)
      task.from = board === 'scheduled' ? 'today' : board;
      targetBoard = 'scheduled';
    }
  }
  boardListOf(store, project, targetBoard).push(task);
  return { task, project, targetBoard };
}

// 보드 이동 — 앱의 moveTaskCore와 같은 정리 규칙.
// 묶인 항목은 그 항목만 묶음에서 빼고 옮깁니다(앱의 "단독 적용" 선택과 같음).
function moveTask(store, loc, toBoard, today) {
  const { project, boardId: fromBoard, list, index, task } = loc;
  const beforeSig = taskSig(task, fromBoard);
  const prevScheduledDate = task.scheduledDate || null;
  if (project && isGrouped(project, task)) ungroupTask(project, task);
  let slot = -1;
  if (fromBoard === 'today' && !task.done && project) {
    slot = todayActiveTasks(store, project, today).findIndex((t) => t.id === task.id);
  }
  list.splice(index, 1);
  delete task.scheduledDate;
  delete task.replyDate;
  delete task.waitingAt;
  delete task.from;
  delete task.snoozedAt;
  delete task.snoozeKind;
  delete task.order;
  const savedSlot = task.todaySlot;
  delete task.todaySlot;
  if (slot >= 0) task.todaySlot = { date: today, index: slot };
  if (toBoard === 'waiting') {
    task.done = false;
    delete task.doneAt;
    task.waitingAt = nowKstIso();
  }
  boardListOf(store, project, toBoard).push(task);
  if (toBoard === 'today' && project) {
    // 같은 날 gotta do를 떠났던 자리로 돌아가면 그 자리로 — 나머지는 지금 보이는 순서를 그대로 번호로 굳힘
    delete task.todaySlot;
    if (savedSlot && savedSlot.date === today && !task.done) {
      const active = todayActiveTasks(store, project, today).filter((t) => t !== task);
      active.splice(Math.min(savedSlot.index, active.length), 0, task);
      active.forEach((t, i) => { t.order = i; });
    }
  }
  stampIfChanged(task, toBoard, beforeSig, prevScheduledDate, today);
  return task;
}

// 날짜 다루기 — 앱의 setDueDateCore/setDeadline과 같은 규칙.
// kind: 'scheduled' | 'deadline' | 'reply'
function setTaskDate(store, loc, kind, value, today) {
  const { project, boardId, task } = loc;
  const beforeSig = taskSig(task, boardId);
  const prevScheduledDate = task.scheduledDate || null;
  if (kind === 'deadline') {
    if (value) {
      if (!isValidDateStr(value)) throw new ApiError(400, 'invalid_request', 'deadline은 YYYY-MM-DD 모양이어야 합니다.');
      task.deadline = value;
    } else {
      delete task.deadline;
    }
    stampIfChanged(task, boardId, beforeSig, prevScheduledDate, today);
    return { task, moved: false };
  }
  if (kind === 'reply') {
    if (boardId !== 'waiting') {
      throw new ApiError(400, 'invalid_request', 'replyDate는 waiting 항목에만 정할 수 있습니다.');
    }
    if (value) {
      if (!isValidDateStr(value)) throw new ApiError(400, 'invalid_request', 'replyDate는 YYYY-MM-DD 모양이어야 합니다.');
      if (value < today) throw new ApiError(400, 'invalid_request', '회신 예정일은 오늘 이전 날짜로 정할 수 없습니다.');
      task.replyDate = value;
    } else {
      delete task.replyDate;
    }
    stampIfChanged(task, boardId, beforeSig, prevScheduledDate, today);
    return { task, moved: false };
  }
  // kind === 'scheduled' — 수행 예정일. waiting/lupin/archive/trash에는 정할 수 없음.
  if (boardId === 'waiting' || boardId === 'lupin' || boardId === 'archive' || boardId === 'trash') {
    throw new ApiError(400, 'invalid_request', '이 보드의 항목에는 수행일을 정할 수 없습니다.');
  }
  if (project && isGrouped(project, task)) ungroupTask(project, task);
  if (boardId === 'scheduled') {
    if (value) {
      if (!isValidDateStr(value)) throw new ApiError(400, 'invalid_request', 'scheduledDate는 YYYY-MM-DD 모양이어야 합니다.');
      task.scheduledDate = value;
      stampIfChanged(task, boardId, beforeSig, prevScheduledDate, today);
      return { task, moved: false };
    }
    // 날짜 지우기 — 오늘 카드에 보이던 항목이면 today에 남고, 아니면 원래 보드로.
    const idx = loc.list.findIndex((t) => t.id === task.id);
    if (idx !== -1) loc.list.splice(idx, 1);
    const wasInTodayCard = (task.scheduledDate || '') <= today;
    const backTo = wasInTodayCard ? 'today' : (task.from || 'today');
    delete task.scheduledDate;
    delete task.from;
    boardListOf(store, project, backTo).push(task);
    stampIfChanged(task, backTo, beforeSig, prevScheduledDate, today);
    return { task, moved: true, boardId: backTo };
  }
  // today/someday에서 날짜 지정 → scheduled 보드로 (from = 원래 보드)
  if (value) {
    if (!isValidDateStr(value)) throw new ApiError(400, 'invalid_request', 'scheduledDate는 YYYY-MM-DD 모양이어야 합니다.');
    const idx = loc.list.findIndex((t) => t.id === task.id);
    if (idx !== -1) loc.list.splice(idx, 1);
    task.scheduledDate = value;
    task.from = boardId;
    boardListOf(store, project, 'scheduled').push(task);
    stampIfChanged(task, 'scheduled', beforeSig, prevScheduledDate, today);
    return { task, moved: true, boardId: 'scheduled' };
  }
  return { task, moved: false };
}

// 할 일 고치기. board(이동)는 scheduledDate보다 나중에 적용합니다.
// (둘 다 주면 board가 최종 위치가 됩니다.)
function applyTaskPatch(store, loc, patch, today) {
  const { project, boardId, task } = loc;
  const beforeSig = taskSig(task, boardId);
  const prevScheduledDate = task.scheduledDate || null;
  let currentLoc = loc;
  let currentBoard = boardId;

  if (patch.text !== undefined) {
    const text = typeof patch.text === 'string' ? patch.text.trim() : '';
    if (!text) throw new ApiError(400, 'invalid_request', 'text를 비울 수 없습니다.');
    task.text = text;
  }
  if (patch.note !== undefined) {
    const note = normalizeNoteInput(patch.note);
    if (note) task.note = note;
    else delete task.note;
  }
  if (patch.subtasks !== undefined) {
    if (!Array.isArray(patch.subtasks)) throw new ApiError(400, 'invalid_request', 'subtasks는 배열이어야 합니다.');
    const base = Date.now();
    task.subtasks = patch.subtasks.map((s, i) => {
      const raw = typeof s === 'string' ? { text: s } : s;
      if (!raw || typeof raw.text !== 'string' || !raw.text.trim()) {
        throw new ApiError(400, 'invalid_request', '하위 항목의 text가 필요합니다.');
      }
      const sub = {
        id: typeof raw.id === 'number' && isFinite(raw.id) ? raw.id : base + i,
        text: raw.text.trim(),
        done: !!raw.done,
      };
      if (sub.done) sub.doneAt = (typeof raw.doneAt === 'string' && raw.doneAt) ? raw.doneAt : nowKstIso();
      return sub;
    });
  }
  if (patch.urgent !== undefined) task.urgent = !!patch.urgent;
  if (patch.snoozedAt !== undefined || patch.snoozeKind !== undefined) {
    if (patch.snoozedAt === null || patch.snoozedAt === '') {
      delete task.snoozedAt;
      delete task.snoozeKind;
    } else if (patch.snoozedAt !== undefined) {
      if (!isValidDateStr(patch.snoozedAt)) throw new ApiError(400, 'invalid_request', 'snoozedAt은 YYYY-MM-DD 모양이어야 합니다.');
      task.snoozedAt = patch.snoozedAt;
      if (patch.snoozeKind === 'week' || patch.snoozeKind === 'rest') task.snoozeKind = patch.snoozeKind;
      else if (patch.snoozeKind === null || patch.snoozeKind === '') delete task.snoozeKind;
      else if (patch.snoozeKind !== undefined) throw new ApiError(400, 'invalid_request', "snoozeKind는 'week' 또는 'rest'여야 합니다.");
    } else if (patch.snoozeKind !== undefined) {
      if (!task.snoozedAt) throw new ApiError(400, 'invalid_request', 'snoozeKind는 snoozedAt과 함께 정합니다.');
      if (patch.snoozeKind === 'week' || patch.snoozeKind === 'rest') task.snoozeKind = patch.snoozeKind;
      else if (patch.snoozeKind === null || patch.snoozeKind === '') delete task.snoozeKind;
      else throw new ApiError(400, 'invalid_request', "snoozeKind는 'week' 또는 'rest'여야 합니다.");
    }
  }
  if (patch.deadline !== undefined) {
    setTaskDate(store, currentLoc, 'deadline', patch.deadline || null, today);
  }
  if (patch.replyDate !== undefined) {
    setTaskDate(store, currentLoc, 'reply', patch.replyDate || null, today);
  }
  if (patch.scheduledDate !== undefined) {
    const r = setTaskDate(store, currentLoc, 'scheduled', patch.scheduledDate || null, today);
    if (r.moved) {
      currentLoc = findTask(store, task.id, {});
      currentBoard = r.boardId;
    }
  }
  if (patch.board !== undefined && patch.board !== currentBoard) {
    const toBoard = patch.board;
    if (!LIVE_BOARDS.includes(toBoard) && toBoard !== 'scheduled') {
      throw new ApiError(400, 'invalid_request', 'board는 today, waiting, someday, scheduled, lupin 중 하나여야 합니다.');
    }
    if (currentBoard === 'archive' || currentBoard === 'trash') {
      throw new ApiError(400, 'invalid_request', '완료 기록·휴지통 항목은 보드를 옮길 수 없습니다. 복제(또 하기)나 되살리기를 쓰세요.');
    }
    if (toBoard === 'scheduled' && !task.scheduledDate) {
      throw new ApiError(400, 'invalid_request', 'scheduled 보드로 옮기려면 scheduledDate가 필요합니다. 날짜를 함께 주세요.');
    }
    moveTask(store, currentLoc, toBoard, today);
    currentLoc = findTask(store, task.id, {});
    currentBoard = toBoard;
  }
  if (patch.done !== undefined) {
    const wantDone = !!patch.done;
    if (wantDone !== task.done) {
      if (currentBoard === 'archive' || currentBoard === 'trash') {
        throw new ApiError(400, 'invalid_request', '완료 기록·휴지통 항목의 완료 상태는 바꿀 수 없습니다.');
      }
      if (currentBoard === 'waiting' && wantDone) {
        throw new ApiError(400, 'invalid_request', 'waiting은 완료 개념이 없습니다. today로 옮긴 뒤 완료하세요.');
      }
      if (wantDone) {
        task.done = true;
        task.doneAt = today;
        task.urgent = false; // 끝낸 일은 긴급 표시를 내려놓음(되돌려도 긴급은 복구하지 않음)
      } else {
        task.done = false;
        delete task.doneAt;
      }
    }
  }
  if (patch.order !== undefined) {
    if (!Number.isInteger(patch.order) || patch.order < 0) {
      throw new ApiError(400, 'invalid_request', 'order는 0 이상의 정수여야 합니다.');
    }
    task.order = patch.order;
  }
  stampIfChanged(task, currentBoard, beforeSig, prevScheduledDate, today);
  return { task, project: currentLoc.project, boardId: currentBoard };
}

// '또 하기' — 앱의 reviveTask와 같은 모양. 원본은 그대로 두고 새 항목을 만듭니다.
function duplicateTask(store, loc, overrides, today) {
  const src = loc.task;
  const text = (overrides && typeof overrides.text === 'string' && overrides.text.trim())
    ? overrides.text.trim()
    : src.text;
  const subtaskTexts = Array.isArray(overrides && overrides.subtasks)
    ? overrides.subtasks
    : (src.subtasks || []).map((s) => s.text);
  const scheduledDate = overrides && overrides.scheduledDate ? overrides.scheduledDate : null;
  if (scheduledDate && !isValidDateStr(scheduledDate)) {
    throw new ApiError(400, 'invalid_request', 'scheduledDate는 YYYY-MM-DD 모양이어야 합니다.');
  }
  const base = Date.now();
  const clone = {
    id: newTaskId(store),
    text,
    done: false,
    urgent: !!src.urgent,
    subtasks: subtaskTexts
      .filter((t) => typeof t === 'string' && t.trim())
      .map((t, i) => ({ id: base + i, text: t.trim(), done: false })),
    updatedAt: Date.now(),
  };
  if (src.note) clone.note = src.note;
  let targetBoard = 'today';
  if (scheduledDate) {
    clone.scheduledDate = scheduledDate;
    clone.scheduledSetAt = today;
    targetBoard = 'scheduled';
  }
  const project = loc.project || store.projects[0];
  boardListOf(store, project, targetBoard).push(clone);
  return { task: clone, project, targetBoard };
}

// 휴지통으로 — 앱의 deleteTask와 같음. group을 풀고 from·deletedAt을 남깁니다.
function trashTask(store, loc, today) {
  const { project, boardId, list, index, task } = loc;
  if (boardId === 'trash') throw new ApiError(400, 'invalid_request', '이미 휴지통에 있는 항목입니다.');
  const beforeSig = taskSig(task, boardId);
  const prevScheduledDate = task.scheduledDate || null;
  if (project && typeof task.group === 'number') {
    const gid = task.group;
    delete task.group;
    cleanGroup(project, gid);
  }
  list.splice(index, 1);
  task.from = boardId;
  task.deletedAt = today;
  boardListOf(store, project, 'trash').push(task);
  stampIfChanged(task, 'trash', beforeSig, prevScheduledDate, today);
  return task;
}

// 완전 삭제 — 휴지통에서만 지우는 게 아니라, 어디에 있든 그 자리에서 완전히 지웁니다.
function deleteTaskPermanently(store, loc) {
  const { list, index } = loc;
  list.splice(index, 1);
}

// 휴지통에서 되살리기 — from 보드로. from이 없거나 못 쓰는 값이면 today로.
function restoreTask(store, loc) {
  const { project, list, index, task } = loc;
  if (loc.boardId !== 'trash') throw new ApiError(400, 'invalid_request', '휴지통에 있는 항목만 되살릴 수 있습니다.');
  list.splice(index, 1);
  const target = TRASH_RESTORE_TARGETS.includes(task.from) ? task.from : 'today';
  delete task.deletedAt;
  delete task.from;
  boardListOf(store, project, target).push(task);
  return { task, boardId: target };
}

// 순서 다시 매기기 — 앱의 commitReorder와 같음. ids 순서대로 order를 0부터 매기고,
// 목록에 없는 항목은 order를 지워서(원래 순서를 지킨 채 맨 뒤로) 둡니다.
function reorderBoard(store, project, boardId, ids, today) {
  if (!LIVE_BOARDS.includes(boardId)) {
    throw new ApiError(400, 'invalid_request', '순서를 바꿀 수 있는 보드는 today, waiting, someday, scheduled, lupin입니다.');
  }
  const list = boardId === 'lupin' ? store.lupin : (project.boards && project.boards[boardId]) || [];
  const byId = new Map(list.map((t) => [t.id, t]));
  const seen = new Set();
  ids.forEach((rawId) => {
    const id = Number(rawId);
    if (!Number.isFinite(id) || !byId.has(id)) {
      throw new ApiError(404, 'task_not_found', '이 보드에 없는 항목이 있습니다. (id: ' + rawId + ')');
    }
    if (seen.has(id)) throw new ApiError(400, 'invalid_request', 'ids에 중복이 있습니다. (id: ' + rawId + ')');
    seen.add(id);
  });
  const beforeSigs = new Map(list.map((t) => [t.id, taskSig(t, boardId)]));
  const prevDates = new Map(list.map((t) => [t.id, t.scheduledDate || null]));
  ids.forEach((rawId, i) => {
    const t = byId.get(Number(rawId));
    t.order = i;
  });
  list.forEach((t) => {
    if (!seen.has(t.id)) delete t.order;
  });
  list.forEach((t) => {
    stampIfChanged(t, boardId, beforeSigs.get(t.id), prevDates.get(t.id), today);
  });
  return list;
}

// ── 메모 보드 ──
function createMemo(store, project, input) {
  const memos = (project.boards && project.boards.memos) || [];
  if (memos.length >= MEMO_MAX) {
    throw new ApiError(400, 'memo_limit', '메모는 프로젝트마다 최대 ' + MEMO_MAX + '개까지만 만들 수 있습니다.');
  }
  const body = typeof input.body === 'string' ? input.body.slice(0, MEMO_BODY_MAX) : '';
  let title = typeof input.title === 'string' ? input.title.trim().slice(0, MEMO_TITLE_MAX) : '';
  if (!title) title = body.trim().split('\n')[0].slice(0, MEMO_TITLE_MAX);
  if (!title) throw new ApiError(400, 'invalid_request', '메모 제목 또는 내용이 필요합니다.');
  if (input.pinned === true && memos.filter((m) => m.pinned).length >= MEMO_PIN_MAX) {
    throw new ApiError(400, 'memo_limit', '핀은 최대 ' + MEMO_PIN_MAX + '개까지만 고정할 수 있습니다.');
  }
  let id = Date.now();
  while (memos.some((m) => m.id === id)) id += 1;
  const memo = { id, title, body, updatedAt: Date.now() };
  if (input.pinned === true) memo.pinned = true;
  memos.push(memo);
  return memo;
}

function patchMemo(store, loc, patch) {
  const { list, memo } = loc;
  const before = JSON.stringify(memo);
  if (patch.title !== undefined || patch.body !== undefined) {
    const body = patch.body !== undefined
      ? (typeof patch.body === 'string' ? patch.body.slice(0, MEMO_BODY_MAX) : '')
      : memo.body;
    let title = patch.title !== undefined
      ? (typeof patch.title === 'string' ? patch.title.trim().slice(0, MEMO_TITLE_MAX) : '')
      : memo.title;
    if (!title) title = body.trim().split('\n')[0].slice(0, MEMO_TITLE_MAX);
    if (!title) throw new ApiError(400, 'invalid_request', '메모 제목 또는 내용이 필요합니다.');
    memo.title = title;
    memo.body = body;
  }
  if (patch.pinned !== undefined) {
    if (patch.pinned === true && !memo.pinned && list.filter((m) => m.pinned).length >= MEMO_PIN_MAX) {
      throw new ApiError(400, 'memo_limit', '핀은 최대 ' + MEMO_PIN_MAX + '개까지만 고정할 수 있습니다.');
    }
    if (patch.pinned === true) memo.pinned = true;
    else delete memo.pinned;
  }
  if (JSON.stringify(memo) !== before) memo.updatedAt = Date.now();
  return memo;
}

// ── 보기용 모양 ──
function taskView(task, project, boardId) {
  return {
    ...task,
    projectId: project ? project.id : null,
    projectName: project ? project.name : null,
    board: boardId,
  };
}
function memoView(memo, project) {
  return { ...memo, projectId: project ? project.id : null, projectName: project ? project.name : null };
}
function projectCounts(project) {
  const b = project.boards || {};
  const counts = {};
  ['today', 'waiting', 'someday', 'scheduled', 'archive', 'trash'].forEach((id) => {
    counts[id] = (b[id] || []).length;
  });
  counts.memos = (b.memos || []).length;
  return counts;
}
function matchesQuery(task, q) {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const hay = [task.text, task.note || '']
    .concat((task.subtasks || []).map((s) => s.text || ''))
    .join('\n').toLowerCase();
  return hay.includes(needle);
}
function collectTasks(store, { projectId, boardId, q } = {}) {
  const out = [];
  const projects = projectId ? store.projects.filter((p) => p.id === projectId) : store.projects;
  if (projectId && projects.length === 0) {
    throw new ApiError(404, 'project_not_found', '해당 프로젝트가 없습니다. (projectId: ' + projectId + ')');
  }
  const boardIds = boardId ? [boardId] : ALL_TASK_BOARDS;
  for (const p of projects) {
    for (const b of boardIds) {
      if (b === 'lupin') continue;
      ((p.boards && p.boards[b]) || []).forEach((t) => {
        if (q && !matchesQuery(t, q)) return;
        out.push(taskView(t, p, b));
      });
    }
  }
  // lupin은 전 프로젝트 공통이라, 프로젝트를 지정하면 포함하지 않는다.
  // board=lupin으로 직접 물을 때, 또는 아무 필터도 없을 때만 포함한다.
  if (boardId === 'lupin' || (!boardId && !projectId)) {
    (store.lupin || []).forEach((t) => {
      if (q && !matchesQuery(t, q)) return;
      out.push(taskView(t, null, 'lupin'));
    });
  }
  return out;
}

module.exports = {
  ApiError,
  BOARD_IDS,
  ALL_TASK_BOARDS,
  LIVE_BOARDS,
  TRASH_RESTORE_TARGETS,
  MEMO_MAX,
  MEMO_PIN_MAX,
  MEMO_TITLE_MAX,
  MEMO_BODY_MAX,
  NOTE_MAX,
  TRASH_KEEP_DAYS,
  DEFAULT_PROJECT_ID,
  DEFAULT_PROJECT_NAME,
  todayKst,
  nowKstIso,
  parseDateParts,
  isValidDateStr,
  daysUntilDue,
  getConfig,
  requireAuth,
  readBody,
  requireMethod,
  sendJson,
  sendOk,
  sendError,
  sbRequest,
  loadRow,
  saveRow,
  loadStore,
  normalizeSubtask,
  normalizeTask,
  normalizeMemos,
  normalizeBoards,
  normalizeStore,
  emptyBoards,
  emptyStore,
  isValidProjectId,
  cleanProjectName,
  migrateArchive,
  serializeStore,
  findTask,
  findMemo,
  taskExists,
  taskSig,
  stampIfChanged,
  groupMembers,
  isGrouped,
  cleanGroup,
  ungroupTask,
  sortByOrder,
  byDueDate,
  clusterGroups,
  todayActiveTasks,
  resolveProject,
  boardListOf,
  newTaskId,
  buildSubtasks,
  normalizeNoteInput,
  createTask,
  moveTask,
  setTaskDate,
  applyTaskPatch,
  duplicateTask,
  trashTask,
  deleteTaskPermanently,
  restoreTask,
  reorderBoard,
  createMemo,
  patchMemo,
  taskView,
  memoView,
  projectCounts,
  matchesQuery,
  collectTasks,
};
