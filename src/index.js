const express = require('express');
const { addonBuilder, getRouter } = require('stremio-addon-sdk');
const config = require('./config');
const { getMeta } = require('./cinemeta');
const { resolveStreams } = require('./providers');
const network = require('./network');
const engine = require('./engine');
const requestContext = require('./requestContext');
const subtitles = require('./subtitles');
const vip = require('./vip');
const { getSubtitles } = require('./subtitleProvider');

const VERSION = '0.3.6';

const builder = new addonBuilder({
  id: 'org.flixnetwork.private',
  version: VERSION,
  name: 'OwFlix',
  description: 'OwFlix — private Stremio addon',
  resources: ['stream', 'subtitles'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [],
});

builder.defineStreamHandler(async (args) => {
  try {
    const parts = String(args.id || '').split(':');
    const imdbId = parts[0];
    if (!/^tt\d+$/.test(imdbId)) return { streams: [] };

    const season = parts[1] ? parseInt(parts[1], 10) : undefined;
    const episode = parts[2] ? parseInt(parts[2], 10) : undefined;
    const type = args.type === 'series' ? 'series' : 'movie';

    const meta = await getMeta(type, imdbId);
    if (!meta || !meta.tmdbId) return { streams: [] };
    if (type === 'series' && (!season || !episode)) return { streams: [] };

    const streams = await resolveStreams({
      type, tmdbId: meta.tmdbId, season, episode, name: meta.name, year: meta.year,
    });
    return { streams, cacheMaxAge: 60, staleError: 300 };
  } catch {
    return { streams: [] };
  }
});

builder.defineSubtitlesHandler(async (args) => {
  try {
    const list = await getSubtitles({ type: args.type, id: args.id });
    return { subtitles: list, cacheMaxAge: 60, staleError: 300 };
  } catch {
    return { subtitles: [] };
  }
});

const addonInterface = builder.getInterface();
const app = express();
app.set('trust proxy', 1);
app.use(requestContext.middleware);

const stats = { subs: 0, subsOk: 0, subsMiss: 0, subsErr: 0, vipMaster: 0, vipVariant: 0, vipSeg: 0, vipMissing: 0 };

app.get('/subs/:token', async (req, res) => {
  const token = String(req.params.token || '').replace(/\.vtt$/i, '');
  stats.subs++;
  try {
    const text = await subtitles.getSubtitleText(token);
    if (!text) {
      stats.subsMiss++;
      console.log('[subs] miss', token.slice(0, 24));
      res.status(404).end('not found');
      return;
    }
    stats.subsOk++;
    console.log('[subs] ok', token.slice(0, 24), text.length);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.end(text);
  } catch {
    stats.subsErr++;
    console.log('[subs] err', token.slice(0, 24));
    res.status(502).end('subtitle error');
  }
});

app.get('/vip/:sid/master.m3u8', (req, res) => {
  stats.vipMaster++;
  const session = vip.getSession(req.params.sid);
  if (!session) { stats.vipMissing++; res.status(404).end('session expired'); return; }
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(vip.buildMaster(session));
});

app.get('/vip/:sid/v/:idx', async (req, res) => {
  stats.vipVariant++;
  try {
    const session = vip.getSession(req.params.sid);
    if (!session) { stats.vipMissing++; res.status(404).end('session expired'); return; }
    const idx = parseInt(String(req.params.idx || '0'), 10);
    const body = await vip.proxyVariant(session, idx);
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(body);
  } catch {
    res.status(502).end('variant error');
  }
});

app.get('/vip/:sid/seg', async (req, res) => {
  stats.vipSeg++;
  try {
    const session = vip.getSession(req.params.sid);
    if (!session) { stats.vipMissing++; res.status(404).end('session expired'); return; }
    const out = await vip.proxySegment(session, String(req.query.p || ''));
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Length', out.buffer.length);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(out.buffer);
  } catch {
    res.status(502).end('segment error');
  }
});

app.get('/health', (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({
    ok: true,
    version: VERSION,
    uptimeSec: Math.round(process.uptime()),
    activeHost: engine.getActiveHost(),
    directory: network.getSummary(),
    stats,
  }));
});

app.get('/', (req, res) => {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const manifest = proto + '://' + (req.headers.host || '127.0.0.1:' + config.PORT) + '/manifest.json';
  const install = manifest.replace(/^https?:\/\//, 'stremio://');
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>OwFlix</title></head>' +
    '<body style="font-family:system-ui,sans-serif;background:#0d0f12;color:#fff;padding:40px;line-height:1.5">' +
    '<h1>OwFlix</h1>' +
    '<p>Private Stremio addon by OwPor. Streams are labelled by quality (1080p/720p) and type.</p>' +
    '<p>Manifest: <code>' + manifest + '</code></p>' +
    '<p><a href="' + install + '" style="color:#7c5cff">Install in Stremio</a></p>' +
    '</body></html>'
  );
});

app.use(getRouter(addonInterface));

const server = app.listen(config.PORT, '0.0.0.0', () => {
  const publicUrl = process.env.RENDER_EXTERNAL_URL || ('http://127.0.0.1:' + config.PORT);
  console.log('OwFlix addon: ' + publicUrl + '/manifest.json');
  network.getDirectory().catch(() => {});
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
