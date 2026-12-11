'use strict';
// POST /api/tasks/:id/restore — 휴지통에서 되살리기. 원래 보드(from)로 돌려보내고,
// from이 없거나 못 쓰는 값이면 today로 되살립니다.
const lib = require('../../_lib');

module.exports = async (req, res) => {
  try {
    lib.requireMethod(req, res, ['POST']);
    lib.requireAuth(req);
    const id = req.query && req.query.id;
    const body = lib.readBody(req);
    const { store, rowUpdatedAt } = await lib.loadStore();
    const scope = {};
    if (body.projectId) scope.projectId = body.projectId;
    const loc = lib.findTask(store, id, scope);
    if (!loc) throw new lib.ApiError(404, 'task_not_found', '해당 항목이 없습니다. (id: ' + id + ')');
    const result = lib.restoreTask(store, loc);
    await lib.saveRow(store, rowUpdatedAt);
    lib.sendOk(res, { task: lib.taskView(result.task, loc.project, result.boardId) });
  } catch (err) {
    lib.sendError(res, err);
  }
};
