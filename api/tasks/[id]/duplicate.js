'use strict';
// POST /api/tasks/:id/duplicate — '또 하기'. 원본은 그대로 두고 새 항목을 만듭니다.
// { text?, scheduledDate?, subtasks? } — 날짜를 주면 scheduled 보드로, 안 주면 today 보드로 만듭니다.
const lib = require('../../_lib');

module.exports = async (req, res) => {
  try {
    lib.requireMethod(req, res, ['POST']);
    lib.requireAuth(req);
    const id = req.query && req.query.id;
    const body = lib.readBody(req);
    const { store, rowUpdatedAt, today } = await lib.loadStore();
    const scope = {};
    if (body.projectId) scope.projectId = body.projectId;
    if (body.board) scope.boardId = body.board;
    const loc = lib.findTask(store, id, scope);
    if (!loc) throw new lib.ApiError(404, 'task_not_found', '해당 항목이 없습니다. (id: ' + id + ')');
    const result = lib.duplicateTask(store, loc, body, today);
    await lib.saveRow(store, rowUpdatedAt);
    lib.sendOk(res, { task: lib.taskView(result.task, result.project, result.targetBoard) });
  } catch (err) {
    lib.sendError(res, err);
  }
};
