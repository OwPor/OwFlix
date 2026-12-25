const crypto = require('crypto');
const config = require('./config');
const network = require('./network');
const { createCache, createLock, extractJsonAfter } = require('./util');

const serverCache = createCache(config.TTL.servers);
const lock = createLock();
const hostStates = new Map();
const failedAt = new Map();
let activeHost = null;
let activeHostAt = 0;
const ACTIVE_TTL = 5 * 60 * 1000;
const FAIL_COOLDOWN = 5 * 60 * 1000;

function state(host) {
  if (!hostStates.has(host)) hostStates.set(host, { jar: new Map([['hv', '1'], ['hv2', '1']]) });
  return hostStates.get(host);
}

function cookieHeader(st) {
  return [...st.jar.entries()].map(([k, v]) => k + '=' + v).join('; ');
}

function absorb(st, res) {
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of cookies) {
    const pair = c.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) st.jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
  }
}

function rnd() {
  return Math.random().toString(36).slice(2);
}

function request(host, path, st) {
  return fetch('https://' + host + path, {
    headers: {
      'User-Agent': config.UA,
      'Cookie': cookieHeader(st),
      'Accept': 'text/html,application/json,*/*',
      'Referer': 'https://' + host + '/',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(config.TIMEOUT.engine),
  }).then(res => { absorb(st, res); return res; });
}

function solvePow(seed, bits) {
  const target = Math.pow(2, 32 - bits);
  for (let n = 1; ; n++) {
    const v = crypto.createHash('sha256').update(seed + ':' + n).digest().readUInt32BE(0);
    if (v < target) return n;
  }
}

async function fetchPageUnlocked(host, path) {
  const st = state(host);
  let res = await request(host, path, st);
  let html = await res.text();
  if (!html.includes('__hvtok=1')) return html;

  const seedRes = await request(host, path + '?__hvtok=1&s=1&r=0&z=' + rnd(), st);
  const seedBody = await seedRes.text();
  let seedJson;
  try { seedJson = JSON.parse(seedBody); } catch { throw new Error('engine seed not JSON'); }
  if (!seedJson || seedJson.stop) throw new Error('engine rate limited');
  if (!seedJson.seed || !seedJson.bits) throw new Error('engine challenge missing');

  const n = solvePow(String(seedJson.seed), +seedJson.bits);
  await (await request(host, path + '?__hvtok=1&seed=' + encodeURIComponent(seedJson.seed) + '&n=' + n + '&r=0&z=' + rnd(), st)).text();

  res = await request(host, path, st);
  html = await res.text();
  if (html.includes('__hvtok=1')) throw new Error('engine challenge not solved');
  return html;
}

function fetchPage(host, path) {
  return lock(host, () => fetchPageUnlocked(host, path));
}

function watchPath({ type, tmdbId, season, episode }) {
  if (type === 'series' || type === 'tv') {
    return '/watch/tv/' + tmdbId + '/' + season + '/' + episode;
  }
  return '/watch/movie/' + tmdbId;
}

function parseServers(html) {
  const m = html.match(/SRV_MAP=(\{[\s\S]*?\}),SRV_DEF="([^"]+)"/);
  if (!m) throw new Error('SRV_MAP not found');
  let names = {};
  try { names = extractJsonAfter(html, 'SRV_NAMES=') || {}; } catch {}
  let recommended = null;
  for (const [key, label] of Object.entries(names)) {
    if (typeof label === 'string' && /[⭐★]/.test(label)) { recommended = key; break; }
  }
  return { map: JSON.parse(m[1]), def: m[2], names, recommended };
}

function candidates() {
  return network.getEngineHosts().then(hosts => {
    const list = [];
    if (activeHost && Date.now() - activeHostAt < ACTIVE_TTL) list.push(activeHost);
    list.push(...hosts, ...config.DEFAULT_ENGINE_HOSTS);
    const unique = [...new Set(list)];
    const cool = unique.filter(h => {
      const f = failedAt.get(h);
      return !f || Date.now() - f > FAIL_COOLDOWN;
    });
    return cool.length ? cool : unique;
  });
}

async function getServers(params) {
  const path = watchPath(params);
  const cached = serverCache.get(path);
  if (cached) return cached;

  const hosts = await candidates();
  let lastErr = null;
  for (const host of hosts) {
    try {
      const html = await fetchPage(host, path);
      const { map, def, names, recommended } = parseServers(html);
      const value = { host, map, def, names, recommended };
      activeHost = host;
      activeHostAt = Date.now();
      failedAt.delete(host);
      serverCache.set(path, value);
      return value;
    } catch (e) {
      failedAt.set(host, Date.now());
      lastErr = e;
    }
  }
  throw lastErr || new Error('no engine host answered');
}

function getActiveHost() {
  return activeHost;
}

module.exports = { getServers, watchPath, getActiveHost };
