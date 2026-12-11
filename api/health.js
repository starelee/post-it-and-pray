'use strict';
// GET /api/health — 인증 없음. 서버가 살아 있는지, 설정이 되어 있는지 확인용.
const lib = require('./_lib');

module.exports = async (req, res) => {
  try {
    lib.requireMethod(req, res, ['GET']);
    const configured = Boolean(
      process.env.SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
      process.env.POSTIT_USER_ID &&
      process.env.POSTIT_API_KEY
    );
    lib.sendOk(res, {
      service: 'post-it-and-pray-api',
      time: new Date().toISOString(),
      configured,
    });
  } catch (err) {
    lib.sendError(res, err);
  }
};
