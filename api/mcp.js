'use strict';
// /api/mcp — Claude 커넥터(MCP, Streamable HTTP, 상태 없음).
// OAuth로 연결할 때 고른 프로젝트 하나의 '오늘' 목록만 읽고 완료 처리합니다.
// 다른 프로젝트·보드·루팡은 읽지도 고치지도 않습니다.
const lib = require('./_lib');
const auth = require('./_oauth');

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

async function callTool(name, args, projectId) {
  const { store, rowUpdatedAt, today } = await lib.loadStore();
  const project = projectOf(store, projectId);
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
