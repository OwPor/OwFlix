module.exports = [
  { key: 'vip', priority: 0, resolve: require('./vip').resolve },
  { key: 'keepfast', priority: 1, resolve: require('./keepfast').resolve },
  { key: 'vixsrc', priority: 2, resolve: require('./vixsrc').resolve },
  { key: 'moviebox', priority: 3, resolve: require('./moviebox').resolve },
];
