'use strict';
// 커넥터용 OAuth 토큰(저장소 없이 HMAC 서명). 서명 키는 POSTIT_API_KEY에서 파생하므로
// 그 키를 바꾸면 발급한 토큰이 전부 무효가 됩니다.
const crypto = require('crypto');

function secret() {
  const key = process.env.POSTIT_API_KEY;
  if (!key) throw new Error('POSTIT_API_KEY missing');
  return crypto.createHmac('sha256', key).update('mcp-oauth-v1').digest();
}
const mac = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');

function safeEqual(x, y) {
  const a = Buffer.from(String(x));
  const b = Buffer.from(String(y));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sign(typ, data, ttlSeconds) {
  const body = Buffer.from(JSON.stringify({ ...data, typ, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  return body + '.' + mac(body);
}

function verify(token, typ) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig || !safeEqual(sig, mac(body))) return null;
  const data = JSON.parse(Buffer.from(body, 'base64url').toString());
  return data.typ === typ && data.exp > Date.now() / 1000 ? data : null;
}

function baseUrl(req) {
  return 'https://' + (req.headers['x-forwarded-host'] || req.headers.host);
}

module.exports = { sign, verify, safeEqual, baseUrl };
