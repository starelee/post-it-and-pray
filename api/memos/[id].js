'use strict';
// /api/memos/:id
// PATCH  — 고치기. { title?, body?, pinned?, projectId? }
// DELETE — 삭제. 메모는 휴지통을 거치지 않고 바로 지워집니다.
const lib = require('../_lib');

module.exports = async (req, res) => {
  try {
    const id = req.query && req.query.id;
    if (req.method === 'PATCH') {
      lib.requireAuth(req);
      const body = lib.readBody(req);
      const { store, rowUpdatedAt } = await lib.loadStore();
      const loc = lib.findMemo(store, id, body.projectId);
      if (!loc) throw new lib.ApiError(404, 'memo_not_found', '해당 메모가 없습니다. (id: ' + id + ')');
      const memo = lib.patchMemo(store, loc, body);
      await lib.saveRow(store, rowUpdatedAt);
      lib.sendOk(res, { memo: lib.memoView(memo, loc.project) });
      return;
    }
    if (req.method === 'DELETE') {
      lib.requireAuth(req);
      const { store, rowUpdatedAt } = await lib.loadStore();
      const projectId = req.query && req.query.project ? req.query.project : undefined;
      const loc = lib.findMemo(store, id, projectId);
      if (!loc) throw new lib.ApiError(404, 'memo_not_found', '해당 메모가 없습니다. (id: ' + id + ')');
      loc.list.splice(loc.index, 1);
      await lib.saveRow(store, rowUpdatedAt);
      lib.sendOk(res, { deleted: true, id: Number(id) });
      return;
    }
    lib.requireMethod(req, res, ['PATCH', 'DELETE']);
  } catch (err) {
    lib.sendError(res, err);
  }
};
