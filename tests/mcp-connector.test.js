// node --test tests/mcp-connector.test.js  (Supabase는 가짜 fetch)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

Object.assign(process.env, { SUPABASE_URL: 'https://x.test', SUPABASE_SERVICE_ROLE_KEY: 's', POSTIT_USER_ID: 'u', POSTIT_API_KEY: 'k'.repeat(32) });
const oauth = require('../api/oauth');
const mcp = require('../api/mcp');
const lib = require('../api/_lib');

const today = lib.todayKst();
const boards = (b) => ({ ...lib.emptyBoards(), ...b });
let data = {
  version: 2, lupin: [], removed: [], projects: [
    { id: 'work', name: '회사', boards: boards({
      today: [{ id: 1, text: '보도자료', done: false, note: '메모', subtasks: [{ id: 's', text: '초안', done: true }] }],
      scheduled: [{ id: 2, text: '이월', done: false, scheduledDate: '2020-01-01' }, { id: 3, text: '나중', done: false, scheduledDate: '2999-01-01' }],
      waiting: [{ id: 4, text: '회신', subtasks: [{ id: 's2', text: '확인', done: true, doneAt: '2026-12-15T09:00:00+09:00' }] }],
      someday: [{ id: 5, text: '언젠가', done: false }],
      archive: [{ id: 6, text: '지난주 완료', done: true, doneAt: '2026-12-10', from: 'today' }],
    }) },
    { id: 'job', name: '구직', boards: boards({ today: [{ id: 9, text: '자소서', done: false }] }) },
  ],
};
let signedIn = 'u';
global.fetch = async (url, o) => {
  if (url.includes('/auth/v1/token')) return { ok: true, json: async () => ({ user: { id: signedIn } }) };
  if (o.method === 'PATCH') data = JSON.parse(o.body).data;
  return { ok: true, status: 200, text: async () => JSON.stringify([{ data, updated_at: 't' }]) };
};

async function call(handler, { method = 'POST', query = {}, body, headers = {} }) {
  const res = { headers: {}, code: 0, body: null,
    setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
    json(o) { this.body = o; return this; }, send(o) { this.body = o; return this; }, end() { return this; } };
  await handler({ method, query, body, headers: { host: 'app.test', ...headers } }, res);
  return res;
}
const redirect = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'v'.repeat(50);
const params = { redirect_uri: redirect, response_type: 'code', code_challenge_method: 'S256', state: 'st',
  code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
const start = (extra) => call(oauth, { method: 'GET', query: { op: 'authorize', ...params, ...extra } });
const back = (cookie) => call(oauth, { method: 'GET', query: { op: 'callback', code: 'g' }, headers: { cookie } });

test('구글 로그인 → 오늘 목록 → 완료, 고른 보드만', async () => {
  assert.equal((await start({ redirect_uri: 'https://evil.test/cb' })).code, 400);
  const cookie = (await start()).headers['Set-Cookie'].split(';')[0];
  assert.equal((await back('')).code, 400);
  signedIn = 'someone-else';
  assert.equal((await back(cookie)).code, 403);
  signedIn = 'u';
  const ticket = /name="ticket" value="([^"]+)"/.exec((await back(cookie)).body)[1];
  const submit = (body) => call(oauth, { query: { op: 'authorize' }, body });
  assert.equal((await submit({ ticket: 'a.b', project: 'work' })).code, 401);
  const step2 = await submit({ ticket, project: 'work' });
  assert.equal(step2.code, 302);
  const code = new URL(step2.headers.Location).searchParams.get('code');
  const grant = { grant_type: 'authorization_code', code, redirect_uri: redirect };
  const tok = (body) => call(oauth, { query: { op: 'token' }, body });
  assert.equal((await tok({ ...grant, code_verifier: 'bad' })).code, 400);
  const tokens = (await tok({ ...grant, code_verifier: verifier })).body;
  assert.equal((await tok({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).code, 200);

  const rpc = (method, p, t = tokens.access_token) => call(mcp, { body: { jsonrpc: '2.0', id: 1, method, params: p }, headers: { authorization: 'Bearer ' + t } });
  assert.equal((await rpc('tools/list', {}, tokens.refresh_token)).code, 401);
  assert.equal((await rpc('tools/list')).body.result.tools.length, 4);
  const list = async () => (await rpc('tools/call', { name: 'list_today_tasks' })).body.result.structuredContent;
  assert.deepEqual((await list()).tasks.map((t) => [t.id, t.carriedOver]), [['1', false], ['2', true]]);
  const first = (await list()).tasks[0];
  assert.equal(first.note, '메모');
  assert.deepEqual(first.subtasks, [{ text: '초안', done: true }]);
  const done = (id) => rpc('tools/call', { name: 'complete_task', arguments: { id } });
  for (const id of ['9', '4', '3']) assert.equal((await done(id)).body.result.isError, true);
  assert.equal((await done('1')).body.result.structuredContent.ok, true);
  assert.equal((await done('1')).body.result.structuredContent.ok, true);
  assert.deepEqual((await list()).tasks.map((t) => t.id), ['2']);
  assert.equal(data.projects[1].boards.today[0].done, false);

  // list_open_tasks — today/waiting/someday/scheduled 전체(완료된 1번은 이제 빠짐), 보드 하나만도 가능
  const openAll = (await rpc('tools/call', { name: 'list_open_tasks' })).body.result.structuredContent;
  assert.equal(openAll.board, null);
  assert.deepEqual(openAll.tasks.map((t) => [t.id, t.board]).sort(), [['2', 'scheduled'], ['3', 'scheduled'], ['4', 'waiting'], ['5', 'someday']]);
  const openWaiting = (await rpc('tools/call', { name: 'list_open_tasks', arguments: { board: 'waiting' } })).body.result.structuredContent;
  assert.deepEqual(openWaiting.tasks.map((t) => t.id), ['4']);
  assert.deepEqual(openWaiting.tasks[0].subtasks, [{ text: '확인', done: true }]);
  assert.equal((await rpc('tools/call', { name: 'list_open_tasks', arguments: { board: 'archive' } })).body.result.isError, true);

  // list_completed_tasks — 항목 자체 완료(archive로 넘어간 것, 오늘 막 끝낸 것)와 하위 항목 완료를 doneAt 오름차순으로
  const since = (await rpc('tools/call', { name: 'list_completed_tasks', arguments: { start: '2026-12-10', end: today } })).body.result.structuredContent;
  assert.deepEqual(since.completions.map((c) => [c.type, c.id || c.taskId]), [['task', '6'], ['subtask', '4'], ['task', '1']]);
  assert.equal(since.completions[1].subtaskText, '확인');
  assert.equal((await rpc('tools/call', { name: 'list_completed_tasks', arguments: { start: today, end: '2026-12-01' } })).body.result.isError, true);
  assert.equal((await rpc('tools/call', { name: 'list_completed_tasks', arguments: { start: 'nope', end: today } })).body.result.isError, true);
});
