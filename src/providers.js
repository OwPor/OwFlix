const config = require('./config');
const engine = require('./engine');
const extractors = require('./extractors');
const { getBaseUrl } = require('./requestContext');
const { createCache } = require('./util');

const streamCache = createCache(config.TTL.streams);

async function race(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function qualityScore(stream) {
  const m = /(\d{3,4})p/.exec((stream.name || '') + ' ' + (stream.title || ''));
  return m ? +m[1] : 0;
}

async function resolveStreams(params) {
  const { type, tmdbId, season, episode } = params;
  const cacheKey = [type, tmdbId, season || '', episode || '', getBaseUrl() || ''].join(':');
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  const ctx = { type, tmdbId, season, episode, name: params.name, year: params.year };

  const enginePromise = race(engine.getServers(params), 3000).catch(() => null);
  const extractorPromises = extractors.map(async ex => {
    const out = await race(ex.resolve(undefined, ctx), config.TIMEOUT.extractor).catch(err => {
      console.error('[extractor]', ex.key, (err && err.message) || String(err));
      return [];
    });
    return { key: ex.key, priority: ex.priority, streams: Array.isArray(out) ? out : [] };
  });

  const [servers, settled] = await Promise.all([enginePromise, Promise.all(extractorPromises)]);

  const recommended = servers && servers.recommended ? servers.recommended : 'vip';
  const rankOf = result => (result.key === recommended ? 0 : result.priority + 1);

  let streams = [];
  for (const result of settled) {
    const rank = rankOf(result);
    for (const s of result.streams) streams.push(Object.assign({}, s, { _rank: rank }));
  }

  const seen = new Set();
  streams = streams.filter(s => {
    if (!s || !s.url || seen.has(s.url)) return false;
    seen.add(s.url);
    return true;
  });
  streams.sort((a, b) => a._rank - b._rank || qualityScore(b) - qualityScore(a));
  for (const s of streams) delete s._rank;

  const hasRecommended = streams.some(s => /⭐/.test(s.name || '') || /^Recommended/.test(s.title || ''));
  if (!hasRecommended && streams.length) {
    const top = streams[0];
    top.name = (top.name || '') + ' ⭐';
    top.title = 'Recommended · ' + (top.title || top.name || '');
  }

  let donor = null;
  for (const s of streams) {
    if (Array.isArray(s.subtitles) && s.subtitles.length && (!donor || s.subtitles.length > donor.subtitles.length)) donor = s;
  }
  if (donor) {
    for (const s of streams) {
      if (!Array.isArray(s.subtitles) || !s.subtitles.length) s.subtitles = donor.subtitles;
    }
  }

  streamCache.set(cacheKey, streams);
  return streams;
}

module.exports = { resolveStreams };
