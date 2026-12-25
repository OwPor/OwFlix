const crypto = require('crypto');
const mb = require('../moviebox');

const LANG3 = {
  en: 'eng', es: 'spa', fr: 'fre', de: 'ger', it: 'ita', pt: 'por', ru: 'rus', ar: 'ara', hi: 'hin',
  ja: 'jpn', ko: 'kor', zh: 'chi', id: 'ind', th: 'tha', vi: 'vie', tr: 'tur', pl: 'pol', nl: 'dut',
  sv: 'swe', da: 'dan', no: 'nor', fi: 'fin', el: 'gre', he: 'heb', cs: 'cze', hu: 'hun', ro: 'rum',
  uk: 'ukr', fa: 'per', tl: 'tgl', ms: 'may',
};

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function fmtSize(n) {
  const b = Number(n) || 0;
  if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
  return Math.round(b / 1048576) + ' MB';
}

function rankSubjects(subjects, { type, name, year }) {
  const wantType = type === 'series' ? 2 : 1;
  const target = norm(name);
  const scored = [];
  for (const s of subjects) {
    if (!s || !s.subjectId) continue;
    if (s.subjectType && Number(s.subjectType) !== wantType) continue;
    const t = norm(s.title);
    let sc = 0;
    if (t === target) sc += 6;
    else if (t.startsWith(target)) sc += 4;
    else if (t.includes(target)) sc += 2;
    if (year && String(s.releaseDate || '').startsWith(String(year))) sc += 2;
    if (sc > 0) scored.push({ s, sc });
  }
  scored.sort((a, b) => b.sc - a.sc);
  return scored.map(x => x.s);
}

async function findItems(subjectId, se, ep, resolution) {
  const found = [];
  for (let page = 1; page <= 6; page++) {
    let r;
    try { r = await mb.resources(subjectId, se, resolution, page, 20); } catch { break; }
    const list = r.list || [];
    for (const it of list) {
      if (Number(it.resolution) !== resolution) continue;
      if (se > 0 || ep > 0) {
        if (Number(it.se) !== se || Number(it.ep) !== ep) continue;
      } else if (Number(it.se) !== 0 || Number(it.ep) !== 0) continue;
      if (!it.resourceLink) continue;
      found.push(it);
    }
    if (!r.pager || !r.pager.hasMore || !list.length) break;
  }
  return found;
}

async function buildCaptions(subjectId, resourceId) {
  try {
    const caps = await mb.extCaptions(subjectId, resourceId);
    const out = [];
    for (const c of caps) {
      if (!c || !c.url) continue;
      const code = String(c.lan || 'en').toLowerCase();
      const lang = LANG3[code] || code || 'eng';
      const id = 'mb-' + (c.id || crypto.createHash('sha1').update(c.url).digest('hex').slice(0, 12));
      out.push({ id, url: c.url, lang, label: c.lanName || lang });
    }
    return out;
  } catch { return []; }
}

function buildStreams(items, captions) {
  const out = [];
  for (const it of items) {
    if (!it || !it.resourceLink) continue;
    if (/macdn\.aoneroom\.com\/other\//.test(it.resourceLink)) continue;
    const res = Number(it.resolution) || 0;
    const label = res ? res + 'p' : 'MP4';
    const stream = {
      name: label,
      title: label + ' · MP4 · ' + fmtSize(it.size),
      url: it.resourceLink,
      behaviorHints: { bingeGroup: 'owflix-mp4-' + label },
    };
    if (captions && captions.length) stream.subtitles = captions;
    out.push(stream);
  }
  return out;
}

async function resolve(embedUrl, ctx) {
  const c = mb.loadCreds();
  if (!c.mail && !c.token && !c.password) return [];
  const name = ctx && ctx.name;
  if (!name) return [];

  let subjects;
  try { subjects = await mb.searchSubjects(name); } catch { return []; }
  const ranked = rankSubjects(subjects, ctx || {});
  if (!ranked.length) return [];

  const resolutions = [480, 360];

  if (ctx.type === 'series') {
    const season = Number(ctx.season) || 1;
    const episode = Number(ctx.episode) || 1;
    for (const sub of ranked.slice(0, 4)) {
      let seasons;
      try { seasons = await mb.seasonInfo(sub.subjectId); } catch { continue; }
      if (!seasons.some(s => Number(s.se) === season)) continue;
      const items = [];
      for (const res of resolutions) {
        const found = await findItems(sub.subjectId, season, episode, res);
        items.push(...found);
      }
      if (items.length) {
        const caps = await buildCaptions(sub.subjectId, items[0].resourceId);
        return buildStreams(items, caps);
      }
    }
    return [];
  }

  for (const sub of ranked.slice(0, 3)) {
    const items = [];
    for (const res of resolutions) {
      const found = await findItems(sub.subjectId, 0, 0, res);
      items.push(...found);
    }
    if (items.length) {
      const caps = await buildCaptions(sub.subjectId, items[0].resourceId);
      return buildStreams(items, caps);
    }
  }
  return [];
}

module.exports = { resolve };
