'use strict';
// POST /api/tasks/reorder — 순서 다시 매기기.
// { projectId?, board, ids: [...] } — ids 순서대로 task.order를 0부터 매깁니다.
// 목록에 없는 항목은 order를 지워서 원래 순서를 지킨 채 맨 뒤로 둡니다.
// 순서는 보드 안에서만 의미 있습니다.
const lib = require('../_lib');

module.exports = async (req, res) => {
  try {
    lib.requireMethod(req, res, ['POST']);
    lib.requireAuth(req);
    const body = lib.readBody(req);
    if (!body.board) throw new lib.ApiError(400, 'invalid_request', 'board가 필요합니다.');
    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      throw new lib.ApiError(400, 'invalid_request', 'ids는 비어 있지 않은 배열이어야 합니다.');
    }
    const { store, rowUpdatedAt, today } = await lib.loadStore();
    const project = lib.resolveProject(store, body.projectId);
    const list = lib.reorderBoard(store, project, body.board, body.ids, today);
    await lib.saveRow(store, rowUpdatedAt);
    lib.sendOk(res, {
      board: body.board,
      tasks: list.map((t) => lib.taskView(t, body.board === 'lupin' ? null : project, body.board)),
    });
  } catch (err) {
    lib.sendError(res, err);
  }
};
