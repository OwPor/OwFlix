const crypto = require('crypto');
const config = require('./config');
const { text, json, http } = require('./util');

const sessions = new Map();
const sessionCache = new Map();
const SESSION_TTL = 4 * 60 * 60 * 1000;
const H = { 'User-Agent': config.UA };

function unescapeJson(s) {
  return String(s).replace(/\\u0026/g, '&').replace(/\\\//g, '/');
}

function decodeJwtExp(token) {
  try {
    const payload = token.split('.')[1];
    const body = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const j = JSON.parse(body);
    return j && j.exp ? j.exp * 1000 : 0;
  } catch { return 0; }
}

function qualityLabel(v) {
  const w = (v && v.width) || 0;
  if (w >= 1900) return '1080p';
  if (w >= 1200) return '720p';
  if (w >= 800) return '480p';
  return '360p';
}

function buildEmbedUrl(ctx) {
  if (ctx.type === 'series' || ctx.type === 'tv') {
    return 'https://embed.vidsrc.si/embed/tv/' + ctx.tmdbId + '/' + ctx.season + '/' + ctx.episode + '?autoplay=1&ds_lang=en';
  }
  return 'https://embed.vidsrc.si/embed/movie/' + ctx.tmdbId + '?autoplay=1&ds_lang=en';
}

async function decryptStreamUrls(j) {
  if (!(j && j.vs && j.data && typeof j.data.stream_urls === 'string')) return j;
  let wasmBytes;
  if (j.vs.wasm_url) {
    wasmBytes = await (await http(j.vs.wasm_url, { headers: H, timeout: 15000 })).arrayBuffer();
  } else if (j.vs.wasm) {
    wasmBytes = Buffer.from(j.vs.wasm, 'base64');
  } else {
    return j;
  }
  const mod = await WebAssembly.compile(wasmBytes);
  const inst = await WebAssembly.instantiate(mod, {});
  const ex = inst.exports;
  const enc = Buffer.from(j.data.stream_urls, 'base64');
  const ptr = ex.alloc(enc.length);
  new Uint8Array(ex.memory.buffer, ptr, enc.length).set(enc);
  const outLen = ex.decrypt(ptr, enc.length);
  const raw = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ptr + 12, outLen));
  j.data.stream_urls = raw.split('\n').filter(Boolean);
  return j;
}

async function getToken(host, genToken) {
  const res = await http(host + '/generate.php?api_token=' + encodeURIComponent(genToken), { headers: H, timeout: 15000 });
  const body = (await res.text()).trim();
  try {
    const jj = JSON.parse(body);
    return typeof jj === 'string' ? jj : (jj.token || jj.data || jj.result || '');
  } catch {}
  return body;
}

function parseVariants(masterText, host) {
  const lines = String(masterText).split(/\r?\n/).map(l => l.trim());
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const res = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]);
    const bw = /BANDWIDTH=(\d+)/.exec(lines[i]);
    let next = '';
    for (let k = i + 1; k < lines.length; k++) { if (lines[k] && !lines[k].startsWith('#')) { next = lines[k]; break; } }
    if (!next) continue;
    let path;
    try { path = new URL(next, host).pathname; } catch { continue; }
    variants.push({
      width: res ? +res[1] : 0,
      height: res ? +res[2] : 0,
      bandwidth: bw ? +bw[1] : 0,
      path,
    });
  }
  return variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
}

function prune() {
  const now = Date.now();
  for (const [sid, s] of sessions) if (s.exp < now) sessions.delete(sid);
  for (const [key, s] of sessionCache) if (s.exp < now) sessionCache.delete(key);
}

async function resolveSession(ctx, embedUrl) {
  const url = embedUrl || buildEmbedUrl(ctx);
  const cached = sessionCache.get(url);
  if (cached && cached.exp > Date.now()) return cached;
  const embedOrigin = new URL(url).origin;

  const embedHtml = await text(url, { headers: { Referer: embedOrigin + '/' }, timeout: config.TIMEOUT.extractor });
  const apiMatch = /data-api="([^"]+)"/i.exec(embedHtml);
  if (!apiMatch) throw new Error('vip data-api missing');
  const dataApi = unescapeJson(apiMatch[1]).replace(/&amp;/g, '&');

  const vsSrc = await json(new URL(dataApi, embedOrigin).href, { headers: { ...H, Referer: url }, timeout: config.TIMEOUT.extractor });
  if (!vsSrc || !vsSrc.src) throw new Error('vip src missing');
  const src = vsSrc.src;
  const srcOrigin = new URL(src).origin;

  const shtml = await text(src, { headers: { ...H, Referer: embedOrigin + '/' }, timeout: config.TIMEOUT.extractor });
  const cfgM = /window\.CFG\s*=\s*(\{[\s\S]*?\});/.exec(shtml);
  if (!cfgM) throw new Error('vip CFG missing');
  const cfg = JSON.parse(unescapeJson(cfgM[1]));
  const playerUrl = new URL(cfg.playerUrl, srcOrigin).href;

  const phtml = await text(playerUrl, { headers: { ...H, Referer: src }, timeout: config.TIMEOUT.extractor });
  const confM = /window\.CONFIG\s*=\s*(\{[\s\S]*?\});/.exec(phtml);
  if (!confM) throw new Error('vip CONFIG missing');
  const conf = JSON.parse(unescapeJson(confM[1]));
  if (!conf.apiToken) {
    const idx = phtml.indexOf('apiToken');
    console.log('[vip] empty apiToken; phtml len', phtml.length, 'snippet:', idx >= 0 ? phtml.slice(Math.max(0, idx - 80), idx + 160) : 'no apiToken key');
  }

  const apiText = await text(conf.api + '&api_token=' + encodeURIComponent(conf.apiToken), {
    headers: { ...H, Referer: playerUrl, Accept: 'application/json' },
    timeout: config.TIMEOUT.extractor,
  });
  const decrypted = await decryptStreamUrls(JSON.parse(apiText));
  const urls = decrypted && decrypted.data && decrypted.data.stream_urls;
  if (!Array.isArray(urls) || !urls.length) throw new Error('vip no stream urls');

  const host = new URL(urls[0]).origin;
  const genToken = decrypted.gen_token || '';
  if (!genToken) throw new Error('vip no gen_token');
  const token = await getToken(host, genToken);
  if (!token) throw new Error('vip token missing');

  const masterPath = new URL(urls[0]).pathname;
  const masterRes = await http(host + masterPath + '?token=' + encodeURIComponent(token), { headers: H, timeout: config.TIMEOUT.extractor });
  if (!masterRes.ok) throw new Error('vip master ' + masterRes.status);
  const variants = parseVariants(await masterRes.text(), host);
  if (!variants.length) throw new Error('vip no variants');

  const sid = crypto.randomBytes(9).toString('hex');
  const exp = Math.min(decodeJwtExp(token) || (Date.now() + 60 * 60 * 1000), Date.now() + SESSION_TTL);
  const session = { sid, host, token, exp, genToken, masterPath, variants };
  sessions.set(sid, session);
  sessionCache.set(url, session);
  prune();
  return session;
}

function getSession(sid) {
  const s = sessions.get(sid);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(sid); return null; }
  return s;
}

async function ensureToken(s) {
  if (s.token && Date.now() < s.exp - 60000) return s.token;
  const t = await getToken(s.host, s.genToken);
  if (!t) throw new Error('vip token refresh failed');
  s.token = t;
  s.exp = Math.min(decodeJwtExp(t) || (Date.now() + 60 * 60 * 1000), Date.now() + SESSION_TTL);
  return t;
}

async function fetchUpstream(s, path) {
  let token = await ensureToken(s);
  for (let attempt = 0; attempt < 2; attempt++) {
    const sep = path.includes('?') ? '&' : '?';
    const u = s.host + path + (/[?&]token=/.test(path) ? '' : sep + 'token=' + encodeURIComponent(token));
    const res = await http(u, { headers: H, timeout: 20000 });
    if ((res.status === 401 || res.status === 403) && attempt === 0) {
      s.exp = 0;
      token = await ensureToken(s);
      continue;
    }
    if (!res.ok) throw new Error('vip upstream ' + res.status);
    return res;
  }
  throw new Error('vip upstream failed');
}

function buildMaster(s) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
  s.variants.forEach((v, i) => {
    const attrs = [];
    if (v.bandwidth) attrs.push('BANDWIDTH=' + v.bandwidth);
    if (v.width && v.height) attrs.push('RESOLUTION=' + v.width + 'x' + v.height);
    lines.push('#EXT-X-STREAM-INF:' + attrs.join(','));
    lines.push('/vip/' + s.sid + '/v/' + i + '.m3u8');
  });
  return lines.join('\n') + '\n';
}

function proxiedUrl(sid, absUrl) {
  return '/vip/' + sid + '/seg?p=' + encodeURIComponent(absUrl.pathname + absUrl.search);
}

function rewriteVariant(s, listText, variantPath) {
  const baseUrl = s.host + variantPath;
  return String(listText).split(/\r?\n/).map(line => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/, (mm, uri) => {
        try { return 'URI="' + proxiedUrl(s.sid, new URL(uri, baseUrl)) + '"'; } catch { return mm; }
      });
    }
    try { return proxiedUrl(s.sid, new URL(t, baseUrl)); } catch { return line; }
  }).join('\n');
}

async function proxyVariant(s, index) {
  const variant = s.variants[index];
  if (!variant) throw new Error('vip variant not found');
  const res = await fetchUpstream(s, variant.path);
  return rewriteVariant(s, await res.text(), variant.path);
}

function photoOffset(pathname) {
  const m = /\/staticp\/([0-9a-f]{32})\/[0-9a-f]{32}\/[A-Za-z0-9_-]{22}-([0-9a-f]{1,10})\.jpg/.exec(pathname);
  if (!m) return 0;
  return parseInt(m[2], 16) - parseInt(m[1].slice(0, 7), 16);
}

async function proxySegment(s, rawPath) {
  const p = String(rawPath || '');
  if (!p.startsWith('/') || p.startsWith('//')) throw new Error('vip bad path');
  const res = await fetchUpstream(s, p);
  const buf = Buffer.from(await res.arrayBuffer());
  const pathname = p.split('?')[0];
  const upstreamType = res.headers.get('content-type') || '';
  const offset = photoOffset(pathname);
  if (offset > 0 && offset < buf.length && (/image\//i.test(upstreamType) || /\.jpg$/i.test(pathname))) {
    return { buffer: buf.subarray(offset), contentType: 'video/mp2t' };
  }
  return { buffer: buf, contentType: /video\/mp2t/i.test(upstreamType) ? 'video/mp2t' : (upstreamType || 'video/mp2t') };
}

module.exports = { resolveSession, getSession, buildMaster, proxyVariant, proxySegment, qualityLabel, buildEmbedUrl };
