const { Pool, types } = require('pg');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
require('dotenv').config();

// PostgreSQL DATE (oid 1082) alanlarını timezone kayması ve Date nesnesine dönüşüm olmadan saf 'YYYY-MM-DD' string olarak döndür
types.setTypeParser(1082, (val) => val);

const isProduction = process.env.NODE_ENV === 'production';
const useSSL = process.env.DATABASE_SSL === 'true' || 
  (process.env.DATABASE_URL && process.env.DATABASE_URL.includes('sslmode=require'));

let sslConfig = false;
if (useSSL) {
  if (process.env.DATABASE_CA) {
    sslConfig = {
      rejectUnauthorized: true,
      ca: process.env.DATABASE_CA,
    };
  } else if (process.env.DB_SSL_ALLOW_SELFSIGNED === 'true') {
    sslConfig = { rejectUnauthorized: false };
  } else if (isProduction) {
    // Üretim ortamında sunucu sertifikası doğrulanır
    sslConfig = { rejectUnauthorized: true };
  } else {
    // Geliştirme ortamında self-signed sertifikalara tolerans gösterilebilir
    sslConfig = { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true' };
  }
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: parseInt(process.env.DB_POOL_MAX || '20', 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  ssl: sslConfig,
});

pool.on('error', (err) => {
  console.error('Beklenmeyen veritabanı havuzu hatası:', err);
});

// Neon gibi bazı yönetilen PostgreSQL sağlayıcıları havuz bağlantılarında
// search_path'i boş bırakabiliyor. Her bağlantıyı ilk kullanımdan önce public
// şemasına sabitleriz (hem pool.query hem pool.connect için).
const rawConnect = pool.connect.bind(pool);

function withSearchPath(client, done) {
  client.query('SET search_path TO public', (err) => {
    if (err) {
      client.release(err);
      return done(err);
    }
    done(null, client);
  });
}

pool.connect = function (...args) {
  const callback = typeof args[0] === 'function' ? args[0] : null;

  if (callback) {
    rawConnect((err, client) => {
      if (err) return callback(err);
      withSearchPath(client, callback);
    });
    return undefined;
  }

  return new Promise((resolve, reject) => {
    rawConnect((err, client) => {
      if (err) return reject(err);
      withSearchPath(client, (setErr, readyClient) => setErr ? reject(setErr) : resolve(readyClient));
    });
  });
};

module.exports = pool;
