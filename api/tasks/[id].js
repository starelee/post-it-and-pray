'use strict';
// /api/tasks/:id
// GET    — 한 항목 조회. ?project=<프로젝트 id>&board=<보드> 로 범위를 좁힐 수 있음.
// PATCH  — 고치기. { text?, note?, subtasks?, urgent?, done?, scheduledDate?, deadline?,
//          replyDate?, snoozedAt?, snoozeKind?, board?, order?, projectId? }
//          board(이동)는 scheduledDate보다 나중에 적용됩니다.
// DELETE — 휴지통으로 보냄. ?permanent=true면 어디에 있든 완전히 삭제합니다.
const lib = require('../_lib');

function scopeFrom(req, body) {
  const scope = {};
  const q = req.query || {};
  if (q.project) scope.projectId = q.project;
  if (q.board) scope.boardId = q.board;
  if (body && body.projectId) scope.projectId = body.projectId;
  if (body && body.board && req.method === 'GET') scope.boardId = body.board;
  return scope;
}

module.exports = async (req, res) => {
  try {
    const id = req.query && req.query.id;
    if (req.method === 'GET') {
      lib.requireAuth(req);
      const { store } = await lib.loadStore();
      const loc = lib.findTask(store, id, scopeFrom(req));
      if (!loc) throw new lib.ApiError(404, 'task_not_found', '해당 항목이 없습니다. (id: ' + id + ')');
      lib.sendOk(res, { task: lib.taskView(loc.task, loc.project, loc.boardId) });
      return;
    }
    if (req.method === 'PATCH') {
      lib.requireAuth(req);
      const body = lib.readBody(req);
      const { store, rowUpdatedAt, today } = await lib.loadStore();
      const loc = lib.findTask(store, id, scopeFrom(req, body));
      if (!loc) throw new lib.ApiError(404, 'task_not_found', '해당 항목이 없습니다. (id: ' + id + ')');
      const result = lib.applyTaskPatch(store, loc, body, today);
      await lib.saveRow(store, rowUpdatedAt);
      lib.sendOk(res, { task: lib.taskView(result.task, result.project, result.boardId) });
      return;
    }
    if (req.method === 'DELETE') {
      lib.requireAuth(req);
      const permanent = req.query && (req.query.permanent === 'true' || req.query.permanent === '1');
      const { store, rowUpdatedAt, today } = await lib.loadStore();
      const loc = lib.findTask(store, id, scopeFrom(req));
      if (!loc) throw new lib.ApiError(404, 'task_not_found', '해당 항목이 없습니다. (id: ' + id + ')');
      if (permanent) {
        lib.deleteTaskPermanently(store, loc);
        await lib.saveRow(store, rowUpdatedAt);
        lib.sendOk(res, { deleted: true, id: loc.task.id });
        return;
      }
      const task = lib.trashTask(store, loc, today);
      await lib.saveRow(store, rowUpdatedAt);
      lib.sendOk(res, { task: lib.taskView(task, loc.project, 'trash') });
      return;
    }
    lib.requireMethod(req, res, ['GET', 'PATCH', 'DELETE']);
  } catch (err) {
    lib.sendError(res, err);
  }
};
