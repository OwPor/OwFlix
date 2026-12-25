const config = require('./config');

async function http(url, opts = {}) {
  const { timeout = config.TIMEOUT.default, headers = {}, ...rest } = opts;
  const init = () => ({
    headers: { 'User-Agent': config.UA, ...headers },
    signal: AbortSignal.timeout(timeout),
    ...rest,
  });
  try {
    return await fetch(url, init());
  } catch (e) {
    if (e && e.name === 'TimeoutError') throw e;
    await new Promise(r => setTimeout(r, 250));
    return fetch(url, init());
  }
}

async function text(url, opts) {
  const res = await http(url, opts);
  const body = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
  return body;
}

async function json(url, opts) {
  const res = await http(url, opts);
  const body = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
  return JSON.parse(body);
}

function createCache(ttlMs) {
  const map = new Map();
  return {
    get(key) {
      const entry = map.get(key);
      if (!entry) return undefined;
      if (entry.exp < Date.now()) { map.delete(key); return undefined; }
      return entry.value;
    },
    set(key, value, ttl = ttlMs) {
      map.set(key, { value, exp: Date.now() + ttl });
      return value;
    },
    delete(key) { map.delete(key); },
  };
}

function createLock() {
  const chains = new Map();
  return function withLock(key, fn) {
    const prev = chains.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    chains.set(key, next.catch(() => {}));
    return next;
  };
}

function extractBalanced(str, startIdx) {
  const open = str[startIdx];
  const close = open === '{' ? '}' : open === '[' ? ']' : null;
  if (!close) return null;
  let depth = 0, inStr = false, esc = false, quote = '';
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === quote) inStr = false;
    } else if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
    } else if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) return str.slice(startIdx, i + 1);
    }
  }
  return null;
}

function extractJsonAfter(str, marker) {
  const idx = str.indexOf(marker);
  if (idx < 0) return null;
  let i = idx + marker.length;
  while (i < str.length && str[i] !== '{' && str[i] !== '[') i++;
  if (i >= str.length) return null;
  const raw = extractBalanced(str, i);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function extractBlockAfter(str, marker) {
  const idx = str.indexOf(marker);
  if (idx < 0) return null;
  let i = idx + marker.length;
  while (i < str.length && str[i] !== '{' && str[i] !== '[') i++;
  if (i >= str.length) return null;
  return extractBalanced(str, i);
}

module.exports = { http, text, json, createCache, createLock, extractBalanced, extractJsonAfter, extractBlockAfter };
