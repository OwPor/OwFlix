const config = require('../config');
const { text, json, extractJsonAfter } = require('../util');
const subtitles = require('../subtitles');
const { getBaseUrl } = require('../requestContext');

function buildEmbedUrl(ctx) {
  if (ctx.type === 'series' || ctx.type === 'tv') {
    return 'https://keepfast.st/embed/tv/' + ctx.tmdbId + '/' + ctx.season + '/' + ctx.episode;
  }
  return 'https://keepfast.st/embed/movie/' + ctx.tmdbId;
}

async function resolve(embedUrl, ctx) {
  const url = embedUrl || buildEmbedUrl(ctx);
  const embedOrigin = new URL(url).origin;
  const embedHtml = await text(url, {
    headers: { Referer: embedOrigin + '/' },
    timeout: config.TIMEOUT.extractor,
  });

  const apiMatch = embedHtml.match(/data-api="([^"]+)"/i);
  if (!apiMatch) throw new Error('keepfast data-api not found');
  const apiUrl = apiMatch[1].replace(/&amp;/g, '&');

  const srcJson = await json(apiUrl, {
    headers: { Referer: embedOrigin + '/', Accept: 'application/json,*/*' },
    timeout: config.TIMEOUT.extractor,
  });
  if (!srcJson || !srcJson.src) throw new Error('keepfast src missing');

  const playerUrl = srcJson.src;
  const playerOrigin = new URL(playerUrl).origin;
  const playerHtml = await text(playerUrl, {
    headers: { Referer: embedOrigin + '/' },
    timeout: config.TIMEOUT.extractor,
  });

  const lsv = extractJsonAfter(playerHtml, 'window.__LSV');
  if (!Array.isArray(lsv)) throw new Error('keepfast __LSV not found');

  const torrents = Array.isArray(lsv[0]) ? lsv[0] : [];
  const metaMap = lsv[1] && typeof lsv[1] === 'object' ? lsv[1] : {};
  const streams = [];
  let firstMasterUrl = null;

  const entries = [];
  for (const [hash, info] of Object.entries(metaMap)) {
    const resList = Array.isArray(info.r) ? info.r.map(Number).filter(Boolean) : [];
    const quality = resList.length ? Math.max(...resList) : 0;
    const matchTorrent = torrents.find(t => {
      const hm = /btih:([0-9a-fA-F]{40})/.exec((t && (t.m || t.magnet)) || '');
      return hm && hm[1].toUpperCase() === hash.toUpperCase();
    });
    entries.push({
      hash,
      key: info.k || '',
      b: info.b || '',
      quality,
      label: (matchTorrent && (matchTorrent.label || matchTorrent.q)) || (quality ? quality + 'p' : 'auto'),
    });
  }
  if (!entries.length) {
    for (const torrent of torrents) {
      const hm = /btih:([0-9a-fA-F]{40})/.exec((torrent && (torrent.m || torrent.magnet)) || '');
      if (!hm) continue;
      const hash = hm[1].toUpperCase();
      entries.push({ hash, key: (metaMap[hash] || {}).k || '', b: '', quality: 0, label: torrent.label || torrent.q || 'auto' });
    }
  }
  entries.sort((a, b) => b.quality - a.quality);

  const resolveEntry = async entry => {
    const edgeUrl = new URL('/lightserv/edge', playerOrigin);
    edgeUrl.searchParams.set('h', entry.hash);
    if (entry.key) edgeUrl.searchParams.set('p', entry.key);

    let edge;
    try {
      edge = await json(edgeUrl.href, { headers: { Referer: playerUrl }, timeout: config.TIMEOUT.extractor });
    } catch { return null; }
    const rawUrls = Array.isArray(edge.u) ? edge.u : Array.isArray(edge.m) ? edge.m : [];
    if (!rawUrls.length) return null;

    const groups = new Map();
    for (const u of rawUrls) {
      let pn;
      try { pn = new URL(u).pathname; } catch { continue; }
      if (!groups.has(pn)) groups.set(pn, []);
      groups.get(pn).push(u);
    }
    let chosen = null;
    if (entry.b) {
      for (const [pn, list] of groups) if (pn.includes('/' + entry.b + '/')) { chosen = list; break; }
    }
    if (!chosen) chosen = [...groups.values()][0] || [];
    const uniqueUrls = [...new Set(chosen)].slice(0, 2);
    return uniqueUrls.length ? { entry, uniqueUrls } : null;
  };

  const resolved = await Promise.all(entries.slice(0, 4).map(resolveEntry));
  for (const res of resolved) {
    if (!res) continue;
    if (!firstMasterUrl) firstMasterUrl = res.uniqueUrls[0];
    const label = res.entry.label || 'auto';
    res.uniqueUrls.forEach((u, i) => {
      streams.push({
        name: label,
        title: label + ' · HLS' + (res.uniqueUrls.length > 1 ? ' · Mirror ' + (i + 1) : ''),
        url: u,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: { request: { 'User-Agent': config.UA } },
          bingeGroup: 'owflix-hls-' + label,
        },
      });
    });
  }

  if (firstMasterUrl && streams.length) {
    try {
      const masterBody = await text(firstMasterUrl, { timeout: config.TIMEOUT.extractor });
      const tracks = subtitles.parseHlsSubtitles(masterBody, firstMasterUrl);
      if (tracks.length) {
        const subs = subtitles.buildSubtitleObjects(tracks, { 'User-Agent': config.UA }, getBaseUrl());
        for (const s of streams) s.subtitles = subs;
      }
    } catch {}
  }

  return streams;
}

module.exports = { resolve };
