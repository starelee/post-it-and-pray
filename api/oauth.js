'use strict';
// /api/oauth?op=... — Claude 커넥터 로그인 (vercel.json의 rewrites로 연결)
// resource / server: 메타데이터, register: 클라이언트 등록, authorize/callback: 구글 로그인과 보드 선택, token: 토큰 발급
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

const COOKIE = 'postit_oauth';
const cookie = (value, age) => COOKIE + '=' + value + '; Path=/oauth; Max-Age=' + age + '; HttpOnly; Secure; SameSite=Lax';

// 1단계: 요청을 쿠키에 담고 구글 로그인(Supabase Auth, PKCE)으로 보냄
function start(req, res) {
  const p = req.query || {};
  if (!REDIRECTS.includes(p.redirect_uri) || p.response_type !== 'code' || !p.code_challenge || p.code_challenge_method !== 'S256') {
    return page(res, 400, '<p>Claude에서 시작한 연결 요청이 아닙니다.</p>');
  }
  const verifier = crypto.randomBytes(32).toString('base64url');
  res.setHeader('Set-Cookie', cookie(auth.sign('flow', { redirect: p.redirect_uri, state: p.state || '', challenge: p.code_challenge, verifier }, 600), 600));
  const url = lib.getConfig().supabaseUrl + '/auth/v1/authorize?' + new URLSearchParams({
    provider: 'google',
    redirect_to: auth.baseUrl(req) + '/oauth/callback',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 's256',
  });
  return page(res, 200, '<p>Claude에서 직접 연결을 시작한 경우에만 진행하세요. post-it-and-pray에서 쓰는 구글 계정으로 로그인합니다.</p>' +
    '<p><a href="' + esc(url) + '">Google로 로그인</a></p>');
}

function readFlow(req) {
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)').exec(req.headers.cookie || '');
  return m ? auth.verify(m[1], 'flow') : null;
}

// 2단계: 구글에서 돌아오면 상은님 계정인지 확인하고 보드를 고르게 함
async function callback(req, res) {
  const flow = readFlow(req);
  const authCode = req.query && req.query.code;
  if (!flow || !authCode) return page(res, 400, '<p>로그인이 끝나지 않았거나 시간이 지났습니다. Claude에서 다시 연결해 주세요.</p>');
  const cfg = lib.getConfig();
  const r = await fetch(cfg.supabaseUrl + '/auth/v1/token?grant_type=pkce', {
    method: 'POST',
    headers: { apikey: cfg.serviceRoleKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ auth_code: authCode, code_verifier: flow.verifier }),
  });
  const session = r.ok ? await r.json() : null;
  if (!session || !session.user || session.user.id !== cfg.userId) {
    return page(res, 403, '<p>이 앱의 주인 계정이 아니거나 로그인에 실패했습니다.</p>');
  }
  const { store } = await lib.loadStore();
  const options = store.projects.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>').join('');
  const ticket = auth.sign('ticket', { redirect: flow.redirect, state: flow.state, challenge: flow.challenge }, 300);
  res.setHeader('Set-Cookie', cookie('', 0));
  return page(res, 200, '<p>Claude가 이 보드의 오늘 할 일만 읽고 완료할 수 있습니다.</p>' +
    '<form method="post" action="/oauth/authorize"><input type="hidden" name="ticket" value="' + esc(ticket) + '">' +
    '<label>보드<select name="project">' + options + '</select></label><button>연결</button></form>');
}

// 3단계: 보드를 고르면 Claude에 코드를 돌려줌
async function grantCode(req, res) {
  const p = form(req);
  const t = auth.verify(p.ticket, 'ticket');
  if (!t) return page(res, 401, '<p>시간이 지났습니다. Claude에서 다시 연결해 주세요.</p>');
  const { store } = await lib.loadStore();
  if (!store.projects.some((x) => x.id === p.project)) return page(res, 400, '<p>보드를 찾지 못했습니다. 다시 연결해 주세요.</p>');
  const url = new URL(t.redirect);
  url.searchParams.set('code', auth.sign('code', { project: p.project, challenge: t.challenge, redirect: t.redirect }, 300));
  if (t.state) url.searchParams.set('state', t.state);
  res.setHeader('Location', url.toString());
  return res.status(302).end();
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
    if (op === 'authorize') return req.method === 'POST' ? await grantCode(req, res) : start(req, res);
    if (op === 'callback') return await callback(req, res);
    if (op === 'token') { lib.requireMethod(req, res, ['POST']); return token(req, res); }
    return res.status(404).json({ error: 'not_found' });
  } catch (err) {
    lib.sendError(res, err);
  }
};
