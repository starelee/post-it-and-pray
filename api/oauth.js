'use strict';
// /api/oauth?op=... — Claude 커넥터 로그인 (vercel.json의 rewrites로 연결)
// resource / server: 메타데이터, register: 클라이언트 등록, authorize: 동의 화면, token: 토큰 발급
const crypto = require('crypto');
const lib = require('./_lib');
const auth = require('./_oauth');

// 코드를 받아 갈 수 있는 곳은 Claude뿐
const REDIRECTS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];
const HOUR = 3600;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');

function page(res, status, inner) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  res.status(status).send('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>post-it-and-pray 연결</title><style>body{font:16px system-ui;max-width:360px;margin:40px auto;padding:0 20px}' +
    'input,select,button{font:inherit;width:100%;box-sizing:border-box;padding:12px;margin:8px 0}</style>' +
    '<h1 style="font-size:20px">post-it-and-pray 연결</h1>' + inner + '</html>');
}

const hidden = (p) => ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type']
  .map((k) => '<input type="hidden" name="' + k + '" value="' + esc(p[k]) + '">').join('');

const keyForm = (p, error) => (error ? '<p>' + esc(error) + '</p>' : '') +
  '<form method="post" action="/oauth/authorize">' + hidden(p) +
  '<label>API 키 (POSTIT_API_KEY)<input type="password" name="api_key" required autocomplete="current-password"></label>' +
  '<button>다음</button></form>';

async function authorize(req, res) {
  const p = req.method === 'POST' ? form(req) : req.query || {};
  if (!REDIRECTS.includes(p.redirect_uri) || p.response_type !== 'code' || !p.code_challenge || p.code_challenge_method !== 'S256') {
    return page(res, 400, '<p>Claude에서 시작한 연결 요청이 아닙니다.</p>');
  }
  if (req.method !== 'POST') return page(res, 200, keyForm(p));

  if (p.ticket) {
    // 2단계: 보드 선택
    if (!auth.verify(p.ticket, 'ticket')) return page(res, 401, keyForm(p, '시간이 지났습니다. 다시 입력해 주세요.'));
    const { store } = await lib.loadStore();
    if (!store.projects.some((x) => x.id === p.project)) return page(res, 400, keyForm(p, '보드를 다시 골라 주세요.'));
    const code = auth.sign('code', { project: p.project, challenge: p.code_challenge, redirect: p.redirect_uri }, 300);
    const url = new URL(p.redirect_uri);
    url.searchParams.set('code', code);
    if (p.state) url.searchParams.set('state', p.state);
    res.setHeader('Location', url.toString());
    return res.status(302).end();
  }

  // 1단계: 키 확인
  if (!process.env.POSTIT_API_KEY || !auth.safeEqual(String(p.api_key || '').trim(), process.env.POSTIT_API_KEY)) {
    return page(res, 401, keyForm(p, 'API 키가 맞지 않습니다.'));
  }
  const { store } = await lib.loadStore();
  const options = store.projects.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>').join('');
  return page(res, 200, '<p>Claude가 이 보드의 오늘 할 일만 읽고 완료할 수 있습니다.</p>' +
    '<form method="post" action="/oauth/authorize">' + hidden(p) +
    '<input type="hidden" name="ticket" value="' + auth.sign('ticket', {}, 300) + '">' +
    '<label>보드<select name="project">' + options + '</select></label><button>연결</button></form>');
}

function form(req) {
  if (typeof req.body === 'string') return Object.fromEntries(new URLSearchParams(req.body));
  return req.body || {};
}

function token(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const p = form(req);
  let project = null;
  if (p.grant_type === 'authorization_code') {
    const code = auth.verify(p.code, 'code');
    const challenge = crypto.createHash('sha256').update(String(p.code_verifier || '')).digest('base64url');
    if (code && code.redirect === p.redirect_uri && auth.safeEqual(challenge, code.challenge)) project = code.project;
  } else if (p.grant_type === 'refresh_token') {
    const refresh = auth.verify(p.refresh_token, 'refresh');
    if (refresh) project = refresh.project;
  }
  if (!project) return res.status(400).json({ error: 'invalid_grant' });
  return res.status(200).json({
    access_token: auth.sign('access', { project }, HOUR),
    token_type: 'Bearer',
    expires_in: HOUR,
    refresh_token: auth.sign('refresh', { project }, 180 * 24 * HOUR),
  });
}

module.exports = async (req, res) => {
  try {
    const op = req.query && req.query.op;
    res.on?.('finish', () => console.log('oauth', op, req.method, res.statusCode));
    const base = auth.baseUrl(req);
    if (op === 'resource') {
      return res.status(200).json({ resource: base + '/api/mcp', authorization_servers: [base] });
    }
    if (op === 'server') {
      return res.status(200).json({
        issuer: base,
        authorization_endpoint: base + '/oauth/authorize',
        token_endpoint: base + '/oauth/token',
        registration_endpoint: base + '/oauth/register',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (op === 'register') {
      lib.requireMethod(req, res, ['POST']);
      const body = lib.readBody(req);
      const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      if (!uris.length || !uris.every((u) => REDIRECTS.includes(u))) return res.status(400).json({ error: 'invalid_redirect_uri' });
      return res.status(201).json({
        client_id: crypto.randomUUID(),
        redirect_uris: uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
    }
    if (op === 'authorize') return await authorize(req, res);
    if (op === 'token') { lib.requireMethod(req, res, ['POST']); return token(req, res); }
    return res.status(404).json({ error: 'not_found' });
  } catch (err) {
    lib.sendError(res, err);
  }
};
