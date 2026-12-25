const { AsyncLocalStorage } = require('async_hooks');
const config = require('./config');

const store = new AsyncLocalStorage();

function middleware(req, res, next) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || ('127.0.0.1:' + config.PORT);
  store.run({ base: proto + '://' + host }, next);
}

function getBaseUrl() {
  const current = store.getStore();
  return current ? current.base : null;
}

module.exports = { middleware, getBaseUrl };
