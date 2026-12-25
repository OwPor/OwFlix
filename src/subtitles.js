const crypto = require('crypto');
const config = require('./config');
const { http } = require('./util');

const SECRET = process.env.SUB_SECRET || 'flixnetwork-private-subtitles-v1';
const TOKEN_TTL = 12 * 60 * 60 * 1000;
const VTT_TTL = 15 * 60 * 1000;
const vttCache = new Map();

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  return Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function sign(payload) {
  return b64url(crypto.createHmac('sha256', SECRET).update(payload).digest().subarray(0, 16));
}

function makeToken(playlistUrl, headers) {
  const payload = b64url(JSON.stringify({ p: playlistUrl, h: headers || {}, e: Date.now() + TOKEN_TTL }));
  return payload + '.' + sign(payload);
}

function readToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expect = sign(payload);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  let data;
  try { data = JSON.parse(fromB64url(payload)); } catch { return null; }
  if (!data || typeof data.p !== 'string' || (data.e && data.e < Date.now())) return null;
  return data;
}

function parseHlsSubtitles(masterText, masterUrl) {
  const tracks = [];
  for (const raw of String(masterText).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    if (!/TYPE=SUBTITLES/.test(line)) continue;
    const name = /NAME="([^"]*)"/.exec(line);
    const lang = /LANGUAGE="([^"]*)"/.exec(line);
    const uri = /URI="([^"]*)"/.exec(line);
    if (!uri) continue;
    let playlistUrl;
    try { playlistUrl = new URL(uri[1], masterUrl).href; } catch { continue; }
    tracks.push({
      name: name ? name[1] : (lang ? lang[1] : 'Subtitle'),
      lang: lang ? lang[1] : 'und',
      playlistUrl,
    });
  }
  return tracks;
}

function buildSubtitleObjects(tracks, headers, baseUrl) {
  const out = [];
  const seen = new Set();
  const base = baseUrl || ('http://127.0.0.1:' + config.PORT);
  for (const track of tracks) {
    const key = track.lang + '|' + track.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const token = makeToken(track.playlistUrl, headers);
    const id = 'sub-' + crypto.createHash('sha1').update(key + '|' + track.playlistUrl).digest('hex').slice(0, 16);
    out.push({
      id,
      url: base + '/subs/' + token + '.vtt',
      lang: track.lang,
      label: track.name,
    });
  }
  return out;
}

const TS_RE = /(\d{1,2}:\d{2}:\d{2}\.\d{1,3}|\d{1,2}:\d{2}\.\d{1,3})/;

function normalizeTimestamp(ts) {
  const [clock, msRaw] = ts.split('.');
  const parts = clock.split(':');
  if (parts.length === 2) parts.unshift('00');
  const ms = (msRaw || '000').padEnd(3, '0').slice(0, 3);
  return parts[0].padStart(2, '0') + ':' + parts[1].padStart(2, '0') + ':' + parts[2].padStart(2, '0') + '.' + ms;
}

function normalizeCueLine(line) {
  if (!/^\s*\d{1,2}:\d{2}(?::\d{2})?\.\d{1,3}\s*-->/.test(line)) return line;
  const idx = line.indexOf('-->');
  const left = line.slice(0, idx).replace(TS_RE, m => normalizeTimestamp(m));
  const right = line.slice(idx + 3).replace(TS_RE, m => normalizeTimestamp(m));
  return left + '-->' + right;
}

function normalizeVtt(text) {
  let t = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  t = t.replace(/^X-TIMESTAMP-MAP=.*\n?/gim, '');
  return t.split('\n').map(line => normalizeCueLine(line)).join('\n');
}

function nextSegmentUrl(playlistText, playlistUrl) {
  const lines = String(playlistText).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  if (!lines.length) return null;
  try { return new URL(lines[lines.length - 1], playlistUrl).href; } catch { return null; }
}

async function fetchVtt(entry) {
  let url = entry.playlistUrl;
  for (let depth = 0; depth < 3; depth++) {
    const res = await http(url, { headers: entry.headers, timeout: 15000 });
    if (!res.ok) throw new Error('subtitle fetch ' + res.status);
    const body = await res.text();
    if (body.trimStart().startsWith('WEBVTT')) return normalizeVtt(body);
    if (body.includes('#EXTM3U') || body.includes('#EXT-X-MEDIA-SEQUENCE')) {
      const next = nextSegmentUrl(body, url);
      if (!next) throw new Error('subtitle playlist empty');
      url = next;
      continue;
    }
    return normalizeVtt(body);
  }
  throw new Error('subtitle resolve failed');
}

async function getSubtitleText(token) {
  const data = readToken(token);
  if (!data) return null;
  const cacheKey = data.p;
  const hit = vttCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) return hit.text;
  const text = await fetchVtt({ playlistUrl: data.p, headers: data.h || {} });
  vttCache.set(cacheKey, { text, exp: Date.now() + VTT_TTL });
  return text;
}

module.exports = { parseHlsSubtitles, buildSubtitleObjects, getSubtitleText, normalizeVtt };
