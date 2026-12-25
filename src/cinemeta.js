const config = require('./config');
const { json, createCache } = require('./util');

const cache = createCache(config.TTL.cinemeta);

async function getMeta(type, imdbId) {
  const key = type + ':' + imdbId;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  const url = 'https://v3-cinemeta.strem.io/meta/' + type + '/' + encodeURIComponent(imdbId) + '.json';
  const body = await json(url, { timeout: 10000 });
  const m = body && body.meta;
  const meta = m ? {
    tmdbId: m.moviedb_id != null ? String(m.moviedb_id) : null,
    name: m.name || '',
    year: m.year || (m.releaseInfo || '').slice(0, 4) || '',
  } : null;
  cache.set(key, meta);
  return meta;
}

async function getMovieDbId(type, imdbId) {
  const meta = await getMeta(type, imdbId);
  return meta ? meta.tmdbId : null;
}

module.exports = { getMeta, getMovieDbId };
