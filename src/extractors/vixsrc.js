const config = require('../config');
const { text, json, extractBalanced, http } = require('../util');
const subtitles = require('../subtitles');
const { getBaseUrl } = require('../requestContext');

const ORIGIN = 'https://vixsrc.to';

function buildApiUrl(ctx) {
  if (ctx.type === 'series' || ctx.type === 'tv') {
    return ORIGIN + '/api/tv/' + ctx.tmdbId + '/' + ctx.season + '/' + ctx.episode;
  }
  return ORIGIN + '/api/movie/' + ctx.tmdbId;
}

function parseMasterPlaylist(html) {
  const params = {};
  let base = null;
  const mpIdx = html.indexOf('window.masterPlaylist');
  if (mpIdx < 0) return { params, base };
  const start = html.indexOf('{', mpIdx);
  if (start < 0) return { params, base };
  const block = extractBalanced(html, start);
  if (!block) return { params, base };
  const pb = /params\s*:\s*\{([\s\S]*?)\}/.exec(block);
  if (pb) {
    for (const m of pb[1].matchAll(/'?(\w+)'?\s*:\s*'([^']*)'/g)) {
      if (m[2]) params[m[1]] = m[2];
    }
  }
  const um = /url\s*:\s*'([^']*)'/.exec(block);
  if (um) base = um[1];
  return { params, base };
}

function parseStreams(html) {
  const m = /window\.streams\s*=\s*(\[[\s\S]*?\]);/.exec(html);
  if (!m) return [];
  try { return JSON.parse(m[1]); } catch { return []; }
}

function maxHeight(playlist) {
  let h = 0;
  for (const m of playlist.matchAll(/RESOLUTION=\d+x(\d+)/g)) {
    const v = parseInt(m[1], 10);
    if (v > h) h = v;
  }
  return h;
}

async function fetchMaster(ctx) {
  const api = await json(buildApiUrl(ctx), {
    headers: { Referer: ORIGIN + '/' },
    timeout: config.TIMEOUT.extractor,
  });
  if (!api || !api.src) throw new Error('vixsrc api missing src');

  const embed = ORIGIN + api.src;
  const html = await text(embed, {
    headers: { Referer: ORIGIN + '/' },
    timeout: config.TIMEOUT.extractor,
  });

  const streams = parseStreams(html);
  const { params, base } = parseMasterPlaylist(html);
  const active = streams.find(s => s && s.active && s.url) || streams[0];
  const bases = [...new Set([active && active.url, base].filter(Boolean))];
  if (!bases.length) throw new Error('vixsrc playlist url missing');

  for (const candidate of bases) {
    const u = new URL(candidate);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    try {
      const res = await http(u.href, {
        headers: { Referer: ORIGIN + '/' },
        timeout: config.TIMEOUT.extractor,
      });
      if (!res.ok) continue;
      const body = await res.text();
      if (!body.includes('#EXTM3U')) continue;
      return { url: u.href, body };
    } catch {}
  }
  throw new Error('vixsrc playlist unavailable');
}

async function resolve(embedUrl, ctx) {
  const { url: chosen, body } = await fetchMaster(ctx);
  const height = maxHeight(body);
  const label = height ? height + 'p' : 'HLS';
  const stream = {
    name: label,
    title: label + ' · HLS',
    url: chosen,
    behaviorHints: {
      notWebReady: true,
      proxyHeaders: { request: { 'User-Agent': config.UA, 'Referer': ORIGIN + '/' } },
      bingeGroup: 'owflix-hls-' + label,
    },
  };
  try {
    const tracks = subtitles.parseHlsSubtitles(body, chosen);
    if (tracks.length) {
      stream.subtitles = subtitles.buildSubtitleObjects(
        tracks,
        { 'User-Agent': config.UA, 'Referer': ORIGIN + '/' },
        getBaseUrl()
      );
    }
  } catch {}
  return [stream];
}

async function getSubtitleTracks(ctx) {
  const { url, body } = await fetchMaster(ctx);
  return subtitles.parseHlsSubtitles(body, url);
}

module.exports = { resolve, getSubtitleTracks };
