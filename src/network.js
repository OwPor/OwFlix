const config = require('./config');
const { http, createCache, extractBlockAfter } = require('./util');

const cache = createCache(config.TTL.directory);
let lastError = null;

function parseSites(html) {
  const block = extractBlockAfter(html, 'const SITES');
  if (!block) return [];
  const out = [];
  for (const m of block.matchAll(/\{\s*domain\s*:\s*["']([^"']+)["']([^{}]*)\}/g)) {
    const body = m[2];
    const name = /name\s*:\s*["']([^"']+)["']/.exec(body);
    const alt = /alt\s*:\s*["']([^"']+)["']/.exec(body);
    out.push({ domain: m[1], name: name ? name[1] : null, alt: alt ? alt[1] : null });
  }
  return out;
}

function parseGroups(html) {
  const block = extractBlockAfter(html, 'const NEW_BRAND_GROUPS');
  if (!block) return {};
  try { return JSON.parse(block); } catch {}

  const groups = {};
  for (const gm of block.matchAll(/"(\w+)"\s*:\s*\[([\s\S]*?)\]\s*(?:,|$)/g)) {
    const items = [];
    for (const om of gm[2].matchAll(/\{([^{}]*)\}/g)) {
      const domain = /"domain"\s*:\s*"([^"]+)"/.exec(om[1]);
      if (!domain) continue;
      const name = /"name"\s*:\s*"([^"]+)"/.exec(om[1]);
      const archived = /"archived"\s*:\s*"([^"]+)"/.exec(om[1]);
      items.push({ domain: domain[1], name: name ? name[1] : null, ...(archived ? { archived: archived[1] } : {}) });
    }
    groups[gm[1]] = items;
  }
  return groups;
}

async function loadDirectory() {
  const res = await http(config.DIRECTORY_URL, { timeout: 12000 });
  if (!res.ok) throw new Error('directory HTTP ' + res.status);
  const html = await res.text();

  const sites = parseSites(html);
  const groups = parseGroups(html);

  let ratings = {};
  try {
    const rr = await http(config.RATINGS_URL, { timeout: 10000 });
    if (rr.ok) {
      const body = await rr.json();
      for (const d of (body && body.domains) || []) ratings[d.domain] = { up: d.up || 0, down: d.down || 0 };
    }
  } catch {}

  const tierOrder = [
    { group: 'streamzy', tier: 0 },
    { group: 'movies', tier: 0 },
  ];
  const brands = [];
  const seen = new Set();
  for (const { group, tier } of tierOrder) {
    for (const b of groups[group] || []) {
      if (!b.domain || b.archived || seen.has(b.domain)) continue;
      seen.add(b.domain);
      const r = ratings[b.domain] || { up: 0, down: 0 };
      brands.push({
        domain: b.domain,
        name: b.name || b.domain,
        group,
        tier,
        engine: group === 'streamzy',
        up: r.up,
        down: r.down,
        score: r.up - r.down,
      });
    }
  }
  brands.sort((a, b) => a.tier - b.tier || b.score - a.score);

  const engineHosts = brands.filter(b => b.engine).map(b => b.domain);
  if (!engineHosts.length) engineHosts.push(...config.DEFAULT_ENGINE_HOSTS);

  return {
    sites,
    groups,
    ratings,
    brands,
    engineHosts,
    legacyDomains: sites.map(s => s.domain),
    updatedAt: Date.now(),
  };
}

async function getDirectory() {
  const hit = cache.get('dir');
  if (hit) return hit;
  const data = await loadDirectory();
  lastError = null;
  cache.set('dir', data);
  return data;
}

async function getEngineHosts() {
  try {
    const data = await getDirectory();
    return data.engineHosts;
  } catch (e) {
    lastError = e.message || String(e);
    return config.DEFAULT_ENGINE_HOSTS;
  }
}

function getSummary() {
  const data = cache.get('dir');
  if (!data) return { loaded: false, error: lastError };
  return {
    loaded: true,
    updatedAt: data.updatedAt,
    engineHosts: data.engineHosts,
    brands: data.brands.length,
    legacyDomains: data.legacyDomains.length,
    ratings: Object.keys(data.ratings).length,
  };
}

module.exports = { getDirectory, getEngineHosts, getSummary };
