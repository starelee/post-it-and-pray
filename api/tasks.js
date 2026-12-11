'use strict';
// /api/tasks
// GET  — 할 일 조회. ?project=<프로젝트 id>&board=<보드>&q=<검색어>
//        생략하면 전체 프로젝트·전체 보드. 각 항목에 projectId, projectName, board이 붙습니다.
// POST — 할 일 만들기. { projectId?, board?, text, scheduledDate?, deadline?, urgent?, note?, subtasks? }
const lib = require('./_lib');

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      lib.requireAuth(req);
      const { project, board, q } = req.query || {};
      if (board && !lib.ALL_TASK_BOARDS.includes(board)) {
        throw new lib.ApiError(400, 'invalid_request', 'board는 today, waiting, someday, scheduled, archive, lupin, trash 중 하나여야 합니다.');
      }
      const { store } = await lib.loadStore();
      const tasks = lib.collectTasks(store, {
        projectId: project || undefined,
        boardId: board || undefined,
        q: typeof q === 'string' ? q : undefined,
      });
      lib.sendOk(res, { tasks, count: tasks.length });
      return;
    }
    if (req.method === 'POST') {
      lib.requireAuth(req);
      const body = lib.readBody(req);
      const { store, rowUpdatedAt, today } = await lib.loadStore();
      const { task, project, targetBoard } = lib.createTask(store, body, today);
      await lib.saveRow(store, rowUpdatedAt);
      lib.sendOk(res, { task: lib.taskView(task, project, targetBoard) });
      return;
    }
    lib.requireMethod(req, res, ['GET', 'POST']);
  } catch (err) {
    lib.sendError(res, err);
  }
};
