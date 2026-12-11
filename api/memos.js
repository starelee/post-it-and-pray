'use strict';
// /api/memos — 메모 보드 (프로젝트별).
// GET  — 목록. ?project=<프로젝트 id> (생략하면 첫 프로젝트).
// POST — 만들기. { projectId?, title?, body?, pinned? }
//        메모는 프로젝트마다 최대 7개, 핀은 최대 3개까지만 만들/고정할 수 있습니다.
const lib = require('./_lib');

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      lib.requireAuth(req);
      const { store } = await lib.loadStore();
      const project = lib.resolveProject(store, (req.query && req.query.project) || undefined);
      const memos = (project.boards && project.boards.memos) || [];
      lib.sendOk(res, {
        projectId: project.id,
        projectName: project.name,
        memos: memos.map((m) => lib.memoView(m, project)),
        count: memos.length,
      });
      return;
    }
    if (req.method === 'POST') {
      lib.requireAuth(req);
      const body = lib.readBody(req);
      const { store, rowUpdatedAt } = await lib.loadStore();
      const project = lib.resolveProject(store, body.projectId);
      const memo = lib.createMemo(store, project, body);
      await lib.saveRow(store, rowUpdatedAt);
      lib.sendOk(res, { memo: lib.memoView(memo, project) });
      return;
    }
    lib.requireMethod(req, res, ['GET', 'POST']);
  } catch (err) {
    lib.sendError(res, err);
  }
};
