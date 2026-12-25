const config = {
  UA: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
  PORT: Number(process.env.PORT) || 7000,
  DIRECTORY_URL: 'https://flixnetwork.is/',
  RATINGS_URL: 'https://flixnetwork.is/ratings.php',
  DEFAULT_ENGINE_HOSTS: ['take5tv.st', 'tap2play.st', 'take2flix.st'],
  TTL: {
    directory: 10 * 60 * 1000,
    cinemeta: 6 * 60 * 60 * 1000,
    servers: 10 * 60 * 1000,
    streams: 60 * 1000,
  },
  TIMEOUT: {
    default: 12000,
    engine: 15000,
    extractor: 20000,
  },
};

module.exports = config;
