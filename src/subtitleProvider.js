const config = require('./config');
const { getMovieDbId } = require('./cinemeta');
const vixsrc = require('./extractors/vixsrc');
const subtitles = require('./subtitles');
const { getBaseUrl } = require('./requestContext');
const { createCache } = require('./util');

const tracksCache = createCache(config.TTL.servers);

async function getTracks(ctx) {
  const key = [ctx.type, ctx.tmdbId, ctx.season || '', ctx.episode || ''].join(':');
  const hit = tracksCache.get(key);
  if (hit) return hit;
  const tracks = await vixsrc.getSubtitleTracks(ctx);
  tracksCache.set(key, tracks);
  return tracks;
}

async function getSubtitles({ type, id }) {
  const parts = String(id || '').split(':');
  const imdbId = parts[0];
  if (!/^tt\d+$/.test(imdbId)) return [];

  const season = parts[1] ? parseInt(parts[1], 10) : undefined;
  const episode = parts[2] ? parseInt(parts[2], 10) : undefined;
  const ctType = type === 'series' ? 'series' : 'movie';
  if (ctType === 'series' && (!season || !episode)) return [];

  const tmdbId = await getMovieDbId(ctType, imdbId);
  if (!tmdbId) return [];

  const ctx = { type: ctType, tmdbId, season, episode };
  const tracks = await getTracks(ctx);
  return subtitles.buildSubtitleObjects(
    tracks,
    { 'User-Agent': config.UA, 'Referer': 'https://vixsrc.to/' },
    getBaseUrl()
  );
}

module.exports = { getSubtitles };
