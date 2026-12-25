const config = require('../config');
const vip = require('../vip');
const { getBaseUrl } = require('../requestContext');

async function resolve(embedUrl, ctx) {
  const session = await vip.resolveSession(ctx, embedUrl);
  const base = getBaseUrl() || ('http://127.0.0.1:' + config.PORT);
  const top = session.variants[0];
  const label = vip.qualityLabel(top);
  return [{
    name: label + ' ⭐',
    title: 'Recommended · ' + label + ' · ' + top.width + '×' + top.height,
    url: base + '/vip/' + session.sid + '/master.m3u8',
    behaviorHints: {
      notWebReady: true,
      bingeGroup: 'owflix-recommended',
    },
  }];
}

module.exports = { resolve };
