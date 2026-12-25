# OwFlix — private Stremio addon

OwFlix is a private Stremio addon that discovers the live FlixNetwork engine, reads
its provider list, and resolves direct HLS streams.

## Run locally

```bash
npm install
npm start
```

Install in Stremio: `http://127.0.0.1:7000/manifest.json`
Health check: `http://127.0.0.1:7000/health`

## Deploy online (free)

The app is a plain Node HTTP server and reads `PORT` from the environment.

### Render (easiest)
1. Push this repo to GitHub.
2. New → Web Service → connect the repo. `render.yaml` is picked up automatically.
3. After deploy, install `https://<service>.onrender.com/manifest.json` in Stremio.

Render's free tier sleeps after ~15 min of inactivity (first request may take ~30-50s).

### Any Docker host
```bash
docker build -t flixnetwork-stremio .
docker run -p 7000:7000 flixnetwork-stremio
```
Works on Koyeb, Hugging Face Spaces, Fly.io, Oracle Cloud Always Free, etc.

## How it works

1. Stremio asks for streams for a `tt...` id (movie) or `tt...:S:E` (series).
2. `cinemeta.js` maps the IMDb id to `moviedb_id` via `v3-cinemeta.strem.io`.
3. `network.js` reads the directory at `flixnetwork.is`:
   - `SITES` (legacy domains) and `NEW_BRAND_GROUPS` (active brands),
   - `ratings.php` (community up/down health),
   - builds a ranked list of active engine hosts (the `streamzy` group:
     `take2flix.st`, `take5tv.st`, `tap2play.st`).
4. `engine.js` tries hosts in order with failover + 5-min cooldown for failures:
   - solves the proof-of-work gate (cookie jar per host, serialized per host),
   - loads the watch page and parses `SRV_MAP` (provider -> embed URL).
5. `providers.js` runs the matching extractors in parallel (gated by `SRV_MAP`),
   prioritizing the server marked ⭐ in `SRV_NAMES` (the recommended server):
   - `extractors/vip.js` (⭐ Recommended, default): vidsrc.si -> signed embed ->
     player page -> `api_token` -> encrypted `stream_urls` decrypted via its
     wasm -> `/generate.php` token -> `/plp` master. Served through the addon's
     `/vip/:sid/*` proxy, which rewrites variant/segment URLs and strips the
     photo prefix from disguised `.jpg` MPEG-TS segments.
   - `extractors/keepfast.js`: embed -> `data-api` -> signed player -> `__LSV`
     map (all qualities incl. hidden 1080p) -> `/lightserv/edge?h=&p=` ->
     direct `.m3u8` mirrors.
   - `extractors/vixsrc.js`: `/api/{movie,tv}` -> embed -> `streams`/`masterPlaylist`
     -> `/playlist/{id}?token=&expires=` -> `.m3u8`.
   - `extractors/moviebox.js`: signed app API (HMAC `x-tr-signature`, dynamic
     `x-client-build`, title search -> resources) -> free 480p/360p MP4 links +
     SRT captions. Uses a local `.moviebox.json` account (`mail`/`password`/`token`,
     gitignored); token auto-refreshes via `user-api/login`.
6. Streams are deduped, sorted by quality, and returned with `behaviorHints`
   (`notWebReady`, `proxyHeaders` UA/Referer, `bingeGroup`).
7. Subtitles: each provider's HLS master playlist is parsed for
   `#EXT-X-MEDIA:TYPE=SUBTITLES` tracks. Each track is registered behind the
   addon's `/subs/:token.vtt` proxy (fetches the subtitle playlist -> `.vtt`
   with the provider's UA/headers) and attached to the stream's `subtitles`
   array, so Stremio's subtitle picker shows them.

If no direct stream resolves, the watch page URL is returned as an `externalUrl`
fallback.

## Notes

- HLS URLs expire (~10 min); they are minted fresh per request.
- Stream hosts require a browser-like `User-Agent` (sent via `proxyHeaders`).
- More providers from `SRV_MAP` can be added under `src/extractors/` and
  registered in `src/extractors/index.js`.
