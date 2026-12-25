const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const HOSTS = ['https://api6.aoneroom.com', 'https://api5.aoneroom.com', 'https://api4.aoneroom.com', 'https://api.inmoviebox.com'];
const SECRET = Buffer.from('efa891974eecd3148df63aa611602defd101259ba521022c57ae0566bd8e', 'hex');
const CERT = '03d4b741632d136bc23e2de4c6adcdb7712f1980b619c183221801730bbd0410';
const PACKAGE = 'com.community.oneroom';

function md5hex(s) { return crypto.createHash('md5').update(s).digest('hex'); }
function randHex(n) { return crypto.randomBytes(n).toString('hex'); }
function randn(n) { return Math.floor(Math.random() * n); }

function credsPath() {
  return process.env.MOVIEBOX_CREDS || path.join(__dirname, '..', '.moviebox.json');
}

let creds = null;
function loadCreds() {
  if (creds) return creds;
  let file = {};
  try { file = JSON.parse(fs.readFileSync(credsPath(), 'utf8')); } catch {}
  creds = {
    mail: process.env.MOVIEBOX_MAIL || file.mail || '',
    password: process.env.MOVIEBOX_PASSWORD || file.password || '',
    token: process.env.MOVIEBOX_TOKEN || file.token || '',
  };
  return creds;
}

function saveToken(token) {
  const c = loadCreds();
  c.token = token;
  try {
    fs.writeFileSync(credsPath(), JSON.stringify({ mail: c.mail, password: c.password, token }, null, 2));
  } catch {}
}

function jwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return (payload.exp || 0) * 1000;
  } catch { return 0; }
}

function genBuildTag(ts) {
  const stamp = `${Math.floor(ts / 1000)}${String(ts % 1000).padStart(3, '0')}000${randn(1000)}`;
  return `${stamp}.${md5hex(CERT + 'oneroom' + stamp)}`;
}

function genClientInfo(tag) {
  const av = [['9', 'PQ3A.190605.03081104'], ['10', 'QP1A.191005.007.A3'], ['11', 'RP1A.200720.011'], ['12', 'S1B.220414.015'], ['13', 'TQ2A.230405.003']][randn(5)];
  const dev = [['23078RKD5C', 'Redmi'], ['2201117TY', 'Redmi'], ['22101316G', 'Redmi'], ['M2012K11AG', 'Redmi']][randn(4)];
  const vc = [50020117, 50020118, 50020119, 50020120, 50020121][randn(5)];
  const tz = ['Asia/Kolkata', 'Asia/Shanghai', 'Asia/Tokyo', 'America/New_York', 'Europe/London'][randn(5)];
  const net = ['NETWORK_WIFI', 'NETWORK_MOBILE'][randn(2)];
  const gaid = randHex(8) + '-' + randHex(4) + '-' + randHex(4) + '-' + randHex(4) + '-' + randHex(12);
  const ci = {
    package_name: PACKAGE, version_name: '4.0.01.0813.03', version_code: vc, os: 'android', os_version: av[0],
    install_ch: 'ps', device_id: randHex(16), install_store: 'ps', gaid, brand: dev[1], model: dev[0],
    system_language: 'en', net, region: 'US', timezone: tz, sp_code: '40401', 'X-Play-Mode': '2', 'X-Client-Build': tag,
  };
  const ua = `com.community.oneroom/${vc} (Linux; U; Android ${av[0]}; en_US; ${dev[0]}; Build/${av[1]}; Cronet/135.0.7012.3)`;
  return { ci: JSON.stringify(ci), ua };
}

function sortedQuery(url) {
  const u = new URL(url);
  const map = new Map();
  for (const [k, v] of u.searchParams.entries()) {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(v);
  }
  if (!map.size) return '';
  const parts = [];
  for (const k of [...map.keys()].sort()) for (const v of map.get(k)) parts.push(k + '=' + v);
  return parts.join('&');
}

function genSig(method, url, body, ts) {
  const u = new URL(url);
  const q = sortedQuery(url);
  const curl = q ? u.pathname + '?' + q : u.pathname;
  let bh = '', bl = '';
  if (body) { const b = Buffer.from(body, 'utf8'); bh = md5hex(b); bl = String(b.length); }
  const canonical = [method.toUpperCase(), 'application/json', 'application/json', bl, String(ts), bh, curl].join('\n');
  const mac = crypto.createHmac('md5', SECRET).update(canonical, 'utf8').digest('base64');
  return `${ts}|2|${mac}`;
}

function genClientToken(ts) {
  return `${ts},${md5hex(String(ts).split('').reverse().join(''))}`;
}

async function rawCall(method, apiPath, bodyObj, token) {
  const body = bodyObj ? JSON.stringify(bodyObj) : undefined;
  let lastErr = null;
  for (const host of HOSTS) {
    try {
      const url = host + apiPath + (apiPath.includes('?') ? '&' : '?') + 'host=' + encodeURIComponent(host);
      const ts = Date.now();
      const tag = genBuildTag(ts);
      const { ci, ua } = genClientInfo(tag);
      const headers = {
        'user-agent': ua, accept: 'application/json', 'content-type': 'application/json',
        'x-client-token': genClientToken(ts), 'x-tr-signature': genSig(method, url, body, ts),
        'x-client-build': tag, 'x-client-info': ci, 'x-client-status': '0',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      };
      const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(15000) });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch {}
      if (res.status >= 500) { lastErr = new Error('HTTP ' + res.status); continue; }
      return { status: res.status, j, text };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('moviebox request failed');
}

async function login() {
  const c = loadCreds();
  if (!c.mail || !c.password) throw new Error('moviebox credentials missing');
  const r = await rawCall('POST', '/wefeed-mobile-bff/user-api/login', { authType: 1, mail: c.mail, password: c.password, package_name: PACKAGE }, null);
  const d = r.j && (r.j.data || r.j);
  const token = d && (typeof d.token === 'string' ? d.token : null);
  if (!token) throw new Error('moviebox login failed');
  saveToken(token);
  return token;
}

async function ensureToken(force) {
  const c = loadCreds();
  if (!force && c.token && jwtExp(c.token) > Date.now() + 60 * 1000) return c.token;
  if (c.password) {
    try { return await login(); } catch {}
  }
  return c.token;
}

async function request(method, apiPath, bodyObj) {
  let token = await ensureToken(false);
  let r = await rawCall(method, apiPath, bodyObj, token);
  const unauth = r.status === 401 || (r.j && r.j.code === 441);
  if (unauth) {
    token = await ensureToken(true);
    r = await rawCall(method, apiPath, bodyObj, token);
  }
  return r;
}

async function searchSubjects(keyword) {
  const r = await request('POST', '/wefeed-mobile-bff/subject-api/search/v2', { keyword, page: 1, perPage: 20 });
  const j = r.j;
  if (!j || !j.data) return [];
  const out = [];
  for (const res of (j.data.results || [])) for (const s of (res.subjects || [])) out.push(s);
  if (!out.length && Array.isArray(j.data.items)) for (const s of j.data.items) if (s && s.subjectId) out.push(s);
  return out;
}

async function seasonInfo(subjectId) {
  const r = await request('GET', `/wefeed-mobile-bff/subject-api/season-info?subjectId=${encodeURIComponent(subjectId)}`);
  return (r.j && r.j.data && r.j.data.seasons) || [];
}

async function resources(subjectId, se, resolution, page = 1, perPage = 20) {
  const r = await request('GET', `/wefeed-mobile-bff/subject-api/resource?subjectId=${encodeURIComponent(subjectId)}&page=${page}&perPage=${perPage}&all=0&se=${se}&pagerMode=0&resolution=${resolution}`);
  const d = r.j && r.j.data;
  return { list: (d && d.list) || [], pager: d && d.pager || {} };
}

async function extCaptions(subjectId, resourceId) {
  const r = await request('GET', `/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId=${encodeURIComponent(subjectId)}&resourceId=${encodeURIComponent(resourceId)}`);
  return (r.j && r.j.data && r.j.data.extCaptions) || [];
}

module.exports = { loadCreds, searchSubjects, seasonInfo, resources, extCaptions };
