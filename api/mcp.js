'use strict';
// /api/mcp — Claude 커넥터(MCP, Streamable HTTP, 상태 없음).
// OAuth로 연결할 때 고른 프로젝트 하나만 읽고(일부는 완료 처리까지) 합니다.
// 다른 프로젝트·루팡은 읽지도 고치지도 않습니다.
const lib = require('./_lib');
const auth = require('./_oauth');

// "열려 있는" 보드 4개(완료 기록 archive, 휴지통 trash, 숨김 메모장 lupin 제외) —
// SCHEMA.md 기준 BOARD_IDS와 같다. list_open_tasks/list_completed_tasks 둘 다 이 범위.
const OPEN_BOARDS = ['today', 'waiting', 'someday', 'scheduled'];
// 완료 기록을 찾을 범위 — 위 4개 + 스윕된 완료 보관함 archive. trash(삭제)·lupin(검색에서도 제외되는
// 숨김 메모장, SCHEMA.md "완료 기록(archive)과 삭제 기록(trash)")은 완료 기록으로 치지 않는다.
const COMPLETION_BOARDS = OPEN_BOARDS.concat(['archive']);

const TOOLS = [
  {
    name: 'list_today_tasks',
    title: '오늘 할 일 보기',
    description: '연결한 보드의 오늘 할 일(안 끝난 것)을 돌려줍니다. carriedOver는 지난 수행 예정일에서 넘어온 항목입니다. note는 메모 앞부분, subtasks는 하위 할 일입니다.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'complete_task',
    title: '할 일 완료',
    description: '오늘 목록의 항목 하나를 완료 처리합니다.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'list_today_tasks가 준 id' } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list_open_tasks',
    title: '안 끝난 할 일 전체 보기',
    description: '연결한 보드의 안 끝난 항목을 today/waiting(기다리는 중)/someday(pray later)/scheduled(날짜 지정) 전체에서 돌려줍니다(board로 하나만 볼 수도 있음). scheduledDate는 수행 예정일이고 마감일이 아닙니다(마감일은 deadline). note는 메모 앞부분, subtasks는 하위 할 일입니다.',
    inputSchema: {
      type: 'object',
      properties: {
        board: { type: 'string', enum: OPEN_BOARDS, description: '이 보드 하나만 보고 싶을 때만 지정. 생략하면 4개 보드 전체.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_completed_tasks',
    title: '완료 기록 보기',
    description: 'start~end(YYYY-MM-DD, KST, 둘 다 포함) 기간에 완료된 항목을 돌려줍니다. type="task"는 항목 자체 완료(doneAt은 날짜만 있음), type="subtask"는 그 항목의 하위 할 일 하나가 완료된 것(doneAt은 시각까지 있음)입니다. doneAt이 없던 옛 하위 항목 완료 기록은 날짜를 알 수 없어 결과에 나오지 않습니다.',
    inputSchema: {
      type: 'object',
      properties: {
        start: { type: 'string', description: '조회 시작일 YYYY-MM-DD (KST, 포함)' },
        end: { type: 'string', description: '조회 종료일 YYYY-MM-DD (KST, 포함)' },
      },
      required: ['start', 'end'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

function projectOf(store, projectId) {
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) throw new lib.ApiError(404, 'project_not_found', '연결한 보드가 없어졌습니다. 커넥터를 다시 연결해 주세요.');
  return project;
}

// 앱의 오늘 카드와 같은 범위: 오늘 목록 + 오늘 수행일 + 지난 수행일(이월)
function todayList(store, project, today) {
  const carried = ((project.boards && project.boards.scheduled) || [])
    .filter((t) => !t.done && t.scheduledDate && t.scheduledDate < today)
    .sort(lib.byDueDate);
  return lib.todayActiveTasks(store, project, today).concat(carried);
}

function taskNote(t) {
  return t.note ? String(t.note).slice(0, 200) : null;
}
function taskSubtasks(t) {
  return (t.subtasks || []).slice(0, 20).map((s) => ({ text: String(s.text || ''), done: !!s.done }));
}

// 보드 하나(또는 OPEN_BOARDS 전체)의 안 끝난 항목.
function openTasksOf(project, boardFilter) {
  const boards = boardFilter ? [boardFilter] : OPEN_BOARDS;
  const out = [];
  boards.forEach((b) => {
    ((project.boards && project.boards[b]) || []).filter((t) => !t.done).forEach((t) => {
      out.push({
        id: String(t.id),
        text: t.text,
        board: b,
        urgent: !!t.urgent,
        scheduledDate: t.scheduledDate || null,
        deadline: t.deadline || null,
        note: taskNote(t),
        subtasks: taskSubtasks(t),
      });
    });
  });
  return out;
}

// start~end(YYYY-MM-DD, 포함) 기간 안에 doneAt이 들어가는지. doneAt은 날짜만일 수도,
// "YYYY-MM-DDTHH:mm:ss+09:00" 시각까지일 수도 있어 앞 10자(날짜)만 비교한다.
function doneAtInRange(doneAt, start, end) {
  if (!doneAt) return false;
  const d = String(doneAt).slice(0, 10);
  return d >= start && d <= end;
}

// 기간 내 완료 기록 — 항목 자체 완료(type: 'task')와 하위 항목 완료(type: 'subtask')를
// COMPLETION_BOARDS(열린 보드 4개 + archive)에서 모아 doneAt 오름차순으로 돌려준다.
// doneAt 없는 옛 하위 항목 완료는 날짜를 모르므로 여기 포함되지 않는다(SCHEMA.md: 추정·백필 안 함).
function completedTasksOf(project, start, end) {
  const out = [];
  COMPLETION_BOARDS.forEach((b) => {
    ((project.boards && project.boards[b]) || []).forEach((t) => {
      if (t.done && doneAtInRange(t.doneAt, start, end)) {
        out.push({ type: 'task', id: String(t.id), text: t.text, board: b, doneAt: t.doneAt, note: taskNote(t) });
      }
      (t.subtasks || []).forEach((s) => {
        if (s.done && doneAtInRange(s.doneAt, start, end)) {
          out.push({ type: 'subtask', taskId: String(t.id), taskText: t.text, board: b, subtaskText: s.text, doneAt: s.doneAt });
        }
      });
    });
  });
  out.sort((a, b) => String(a.doneAt).localeCompare(String(b.doneAt)));
  return out;
}

async function callTool(name, args, projectId) {
  const { store, rowUpdatedAt, today } = await lib.loadStore();
  const project = projectOf(store, projectId);
  if (name === 'list_open_tasks') {
    const board = args && args.board;
    if (board && !OPEN_BOARDS.includes(board)) {
      throw new lib.ApiError(400, 'invalid_request', 'board는 today, waiting, someday, scheduled 중 하나여야 합니다.');
    }
    const tasks = openTasksOf(project, board);
    return { board: board || null, count: tasks.length, tasks };
  }
  if (name === 'list_completed_tasks') {
    const start = args && args.start;
    const end = args && args.end;
    if (!lib.isValidDateStr(start) || !lib.isValidDateStr(end) || start > end) {
      throw new lib.ApiError(400, 'invalid_request', 'start/end는 YYYY-MM-DD이고 start가 end보다 늦을 수 없습니다.');
    }
    const completions = completedTasksOf(project, start, end);
    return { start, end, count: completions.length, completions };
  }
  const tasks = todayList(store, project, today);
  if (name === 'list_today_tasks') {
    return {
      board: project.name,
      date: today,
      count: tasks.length,
      tasks: tasks.map((t) => ({
        id: String(t.id),
        text: t.text,
        urgent: !!t.urgent,
        deadline: t.deadline || null,
        carriedOver: !!(t.scheduledDate && t.scheduledDate < today),
        note: t.note ? String(t.note).slice(0, 200) : null,
        subtasks: (t.subtasks || []).slice(0, 20).map((s) => ({ text: String(s.text || ''), done: !!s.done })),
      })),
    };
  }
  const id = String((args && args.id) || '');
  const task = tasks.find((t) => String(t.id) === id);
  if (!task) {
    // 이미 끝낸 항목을 다시 누른 경우는 성공으로 처리
    const loc = lib.findTask(store, id, { projectId });
    if (loc && loc.task.done) return { ok: true, id };
    throw new lib.ApiError(404, 'task_not_found', '오늘 목록에 없는 항목입니다.');
  }
  lib.applyTaskPatch(store, lib.findTask(store, task.id, { projectId }), { done: true }, today);
  await lib.saveRow(store, rowUpdatedAt);
  return { ok: true, id };
}

async function handle(msg, projectId) {
  const { id, method, params } = msg;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'initialize') {
    return ok({
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'post-it-and-pray', version: '1.0.0' },
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'tools/call') {
    const name = params && params.name;
    if (!TOOLS.some((t) => t.name === name)) return fail(-32602, 'Unknown tool');
    try {
      const data = await callTool(name, params.arguments, projectId);
      return ok({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
    } catch (err) {
      const message = err instanceof lib.ApiError ? err.message : '서버 오류가 발생했습니다.';
      return ok({ content: [{ type: 'text', text: message }], isError: true });
    }
  }
  return fail(-32601, 'Method not found');
}

module.exports = async (req, res) => {
  try {
    res.on?.('finish', () => console.log('mcp', req.method, res.statusCode));
    const bearer = /^Bearer\s+(.+)$/.exec(req.headers.authorization || '');
    const token = bearer ? auth.verify(bearer[1].trim(), 'access') : null;
    if (!token) {
      res.setHeader('WWW-Authenticate', 'Bearer resource_metadata="' + auth.baseUrl(req) + '/.well-known/oauth-protected-resource"');
      res.status(401).json({ error: 'invalid_token' });
      return;
    }
    lib.requireMethod(req, res, ['POST']);
    const msg = lib.readBody(req);
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }
    if (msg.id === undefined) { res.status(202).end(); return; } // 알림
    res.status(200).json(await handle(msg, token.project));
  } catch (err) {
    lib.sendError(res, err);
  }
};
