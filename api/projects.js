'use strict';
// GET /api/projects — 프로젝트 목록 (id, name, 보드별 개수) + 공통 lupin 개수.
const lib = require('./_lib');

module.exports = async (req, res) => {
  try {
    lib.requireMethod(req, res, ['GET']);
    lib.requireAuth(req);
    const { store } = await lib.loadStore();
    lib.sendOk(res, {
      projects: store.projects.map((p) => ({
        id: p.id,
        name: p.name,
        boards: lib.projectCounts(p),
      })),
      lupinCount: (store.lupin || []).length,
      removedProjectIds: store.removed || [],
    });
  } catch (err) {
    lib.sendError(res, err);
  }
};
