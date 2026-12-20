const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
require('dotenv').config();
require('express-async-errors');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const pool = require('./db/pool');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'degistirin-lutfen-uzun-rastgele-bir-anahtar') {
  console.warn('UYARI: JWT_SECRET ortam değişkeni güvenli ve rastgele bir anahtarla ayarlanmalıdır.');
}

const app = express();

// Reverse proxy desteği (Cloudflare Tunnel, Nginx, Docker vb. arkasında gerçek IP tespiti ve rate-limit uyumluluğu)
const trustProxySetting = process.env.TRUST_PROXY
  ? (process.env.TRUST_PROXY === 'true' ? true : (!isNaN(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY))
  : 1;
app.set('trust proxy', trustProxySetting);

// Güvenlik başlıkları (Helmet)
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:", "http:", "https:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", "data:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
    },
  },
}));

const { requireAuth } = require('./middleware/auth');

// CORS Yapılandırması (Production-ready whitelist ve same-origin koruması)
const rawCorsOrigin = process.env.CORS_ORIGIN;
let corsOptions;

if (rawCorsOrigin && rawCorsOrigin.trim() !== '*') {
  const allowedSet = new Set(
    rawCorsOrigin.split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean)
  );
  corsOptions = {
    origin(origin, callback) {
      if (!origin || allowedSet.has(origin.replace(/\/$/, ''))) {
        return callback(null, true);
      }
      return callback(new Error(`CORS engellendi: "${origin}" yetkili adres listesinde yok.`));
    },
    credentials: true,
  };
} else if (process.env.NODE_ENV === 'production' && !rawCorsOrigin) {
  corsOptions = {
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      return callback(new Error('CORS engellendi: Üretim ortamında CORS_ORIGIN tanımlanmalıdır.'));
    },
    credentials: true,
  };
} else {
  corsOptions = {
    origin: true,
    credentials: true,
  };
}

app.use(cors(corsOptions));

// Girdi boyutu kısıtı (DoS koruması)
app.use(express.json({ limit: '2mb' }));

const syncService = require('./modules/sync/sync.service');
const { recordActivityFromRequest } = require('./modules/activity-notifications/activity-notifications.service');

// Canlı Senkronizasyon Tetikleyici Middleware
// Herhangi bir başarılı POST/PUT/PATCH/DELETE işleminde tüm bağlı istemcilere anında sinyal gönderir.
// Ayrıca yönetici dışındaki kullanıcıların başarılı değişikliklerini kalıcı aktivite bildirimi
// olarak kaydedip yöneticilere SSE üzerinden anlık iletir.
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();

  const originalJson = res.json;
  let capturedBody;
  res.json = function captureJson(body) {
    capturedBody = body;
    return originalJson.call(this, body);
  };

  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    // Router içindeki finish anında req.path mount'a göre görecelidir; tam yol originalUrl'dedir.
    const originalPath = String(req.originalUrl || req.url || '').split('?')[0];
    const isAuthOnly = originalPath.startsWith('/api/auth/login') || originalPath.startsWith('/api/auth/refresh');
    if (isAuthOnly) return;

    syncService.notifyChange({
      path: originalPath,
      method: req.method,
      user: req.user?.name,
    });

    if (req.user && req.user.id && originalPath.startsWith('/api/')) {
      recordActivityFromRequest(req, capturedBody).catch((err) => {
        console.error('Aktivite bildirimi kaydedilemedi:', req.method, originalPath, err.message);
      });
    }
  });
  next();
});

// Hız sınırlama (Rate Limiting) — Geliştirme/test ortamında limitler esnek tutulur
const isDev = process.env.NODE_ENV !== 'production';

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 10000 : 300,
  skip: (req) => req.path.startsWith('/sync/'),
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false, default: true },
  message: { error: 'Çok fazla istek gönderildi. Lütfen biraz sonra tekrar deneyin.' },
});
app.use('/api', apiLimiter);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 2000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false, default: true },
  message: { error: 'Çok fazla giriş denemesi yapıldı. Lütfen 15 dakika sonra tekrar deneyin.' },
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/first-admin', authLimiter);

// Güvenli dosya erişimi: Yalnızca yetkili oturum veya kurumsal logo erişebilir
const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads');

// Tarayıcıda doğrudan açılan bağlantılarda ham JSON yerine anlaşılır bir sayfa gösterir.
// API çağrıları (Accept: application/json veya */*) JSON yanıt almaya devam eder.
function sendUploadNotFound(req, res) {
  if (/\btext\/html\b/i.test(req.headers.accept || '')) {
    return res.status(404).type('html').send(`<!DOCTYPE html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dosya bulunamadı</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f6f8;color:#1f2937;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:32px;max-width:460px;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.06)}
h1{font-size:20px;margin:0 0 12px}p{margin:0 0 20px;line-height:1.5;color:#4b5563}a{color:#2563eb;text-decoration:none;font-weight:600}</style>
</head><body><div class="card"><h1>Dosya bulunamadı</h1>
<p>Bu belge sunucuda mevcut değil. Belgeyi yeniden yüklemek için uygulamaya dönüp ilgili kaydı düzenleyin.</p>
<a href="/">Uygulamaya dön</a></div></body></html>`);
  }
  return res.status(404).json({ error: 'Dosya bulunamadı.' });
}

// Veritabanında saklanan yüklemeyi döndürür (yeni yüklemeler burada tutulur)
async function findStoredUpload(filename) {
  try {
    const { rows } = await pool.query(
      'SELECT mime_type, data FROM uploaded_files WHERE storage_key = $1',
      [filename]
    );
    return rows[0] || null;
  } catch (err) {
    console.error('Yüklenen dosya veritabanından okunamadı:', err.message);
    return null;
  }
}

function sendStoredUpload(res, stored) {
  res.setHeader('Content-Type', stored.mime_type || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  return res.send(stored.data);
}

app.get('/uploads/:filename', async (req, res, next) => {
  const safeFilename = path.basename(req.params.filename);

  // Giriş ekranı ve arayüz kurumsal logosu herkese açık gösterilebilir
  if (safeFilename.startsWith('logo-') || safeFilename.toLowerCase().endsWith('.ico')) {
    const stored = await findStoredUpload(safeFilename);
    if (stored) return sendStoredUpload(res, stored);
    const filePath = path.join(uploadDir, safeFilename);
    if (!fs.existsSync(filePath)) {
      return sendUploadNotFound(req, res);
    }
    return res.sendFile(filePath);
  }

  // Özel belgeler (arıza fotoğrafları, sertifikalar, PDF raporları) için oturum doğrulaması
  return requireAuth(req, res, async () => {
    try {
      const stored = await findStoredUpload(safeFilename);
      if (stored) return sendStoredUpload(res, stored);
      // Güncelleme öncesinden kalan diskteki dosyalar için geriye dönük destek
      const filePath = path.join(uploadDir, safeFilename);
      if (!fs.existsSync(filePath)) {
        return sendUploadNotFound(req, res);
      }
      return res.sendFile(filePath);
    } catch (err) {
      next(err);
    }
  });
});

// Frontend ve istemci varlıkları doğrudan sunulur
const frontendDir = path.resolve(__dirname, '../../');
app.get(['/', '/fabrika-bakim.html', '/index.html'], (req, res) => {
  const fPath = path.join(frontendDir, 'fabrika-bakim.html');
  if (fs.existsSync(fPath)) {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    return res.sendFile(fPath);
  }
  res.json({ ok: true, message: 'Fabrika Bakım API çalışıyor.' });
});
app.get('/api-client.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(frontendDir, 'api-client.js'));
});
app.get('/cmms-sync.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(frontendDir, 'cmms-sync.js'));
});
app.get('/table-sort.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(frontendDir, 'table-sort.js'));
});
app.get('/qr-tools.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(frontendDir, 'qr-tools.js'));
});
// Yerel olarak paketlenmiş üçüncü taraf tarayıcı kütüphaneleri (QR üretimi/okuma)
app.use('/vendor', express.static(path.join(frontendDir, 'vendor'), {
  fallthrough: false,
  maxAge: '7d',
  setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=604800, immutable'),
}));
app.get('/manifest.json', (req, res) => {
  const mPath = path.join(frontendDir, 'manifest.json');
  if (fs.existsSync(mPath)) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    return res.sendFile(mPath);
  }
  res.status(404).end();
});
app.get('/sw.js', (req, res) => {
  const sPath = path.join(frontendDir, 'sw.js');
  if (fs.existsSync(sPath)) {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(sPath);
  }
  res.status(404).end();
});
app.get('/icon-192.png', (req, res) => res.sendFile(path.join(frontendDir, 'icon-192.png')));
app.get('/icon-512.png', (req, res) => res.sendFile(path.join(frontendDir, 'icon-512.png')));
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(frontendDir, 'favicon.ico')));
app.get(['/Fabrika Bakım Yönetimi.ico', '/Fabrika%20Bak%C4%B1m%20Y%C3%B6netimi.ico'], (req, res) => {
  res.sendFile(path.join(frontendDir, 'Fabrika Bakım Yönetimi.ico'));
});

// ---- Modüller ----
app.use('/api/auth', require('./modules/auth/auth.routes'));
app.use('/api/users', require('./modules/users/users.routes'));
app.use('/api/roles', require('./modules/roles/roles.routes'));
app.use('/api/asset-groups', require('./modules/asset-groups/asset-groups.routes'));
app.use('/api/assets', require('./modules/assets/assets.routes'));
app.use('/api/materials', require('./modules/materials/materials.routes'));
app.use('/api/stock', require('./modules/stock/stock.routes'));
app.use('/api/needs-list', require('./modules/needs-list/needs-list.routes'));
app.use('/api/suppliers', require('./modules/suppliers/suppliers.routes'));
app.use('/api/purchases', require('./modules/purchases/purchases.routes'));

app.use('/api/maintenance', require('./modules/maintenance/maintenance.routes'));
app.use('/api/work-orders', require('./modules/work-orders/work-orders.routes'));
app.use('/api/reports', require('./modules/reports/reports.routes'));
app.use('/api/notifications', require('./modules/notifications/notifications.routes'));
app.use('/api/faults', require('./modules/faults/faults.routes'));
app.use('/api/fault-notifications', require('./modules/fault-notifications/fault-notifications.routes'));
app.use('/api/activity-notifications', require('./modules/activity-notifications/activity-notifications.routes'));

app.use('/api/inspections', require('./modules/inspections/inspections.routes'));
app.use('/api/ext-maintenance', require('./modules/ext-maintenance/ext-maintenance.routes'));
app.use('/api/calibrations', require('./modules/calibrations/calibrations.routes'));

app.use('/api/projects', require('./modules/projects/projects.routes'));
app.use('/api/uploads', require('./modules/uploads/uploads.routes'));
app.use('/api/backups', require('./modules/backups/backup.routes'));
app.use('/api/settings', require('./modules/settings/settings.routes'));
app.use('/api/audit-logs', require('./modules/audit-logs/audit-logs.routes'));
app.use('/api/sync', require('./modules/sync/sync.routes'));

app.get('/api/health', (req, res) => res.json({ ok: true, timestamp: new Date().toISOString() }));

// 404 handler
app.use((req, res, next) => {
  res.status(404).json({ error: `Uç nokta bulunamadı: ${req.method} ${req.originalUrl}` });
});

// Merkezi hata yakalayıcı
app.use((err, req, res, next) => {
  if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Yüklenen dosya boyutu izin verilen sınırı (100 MB) aşıyor.' });
    }
    return res.status(400).json({ error: `Dosya yükleme hatası: ${err.message}` });
  }

  if (err.message && (err.message.includes('Desteklenmeyen dosya') || err.message.includes('kabul edilir'))) {
    console.warn(`[Dosya Yükleme Uyarısı] ${err.message}`);
    return res.status(400).json({ error: err.message });
  }

  if (err.code === '23505') {
    return res.status(400).json({ error: 'Bu kayıt veya benzersiz kod zaten mevcut.' });
  }

  if (err.code === '23503') {
    return res.status(400).json({ error: 'İlişkili kayıt bulunamadı veya bu kayda bağlı başka veriler var.' });
  }

  if (err.code === '22P02') {
    return res.status(400).json({ error: 'Geçersiz veri veya kimlik (ID) biçimi.' });
  }

  console.error('Hata:', err);

  const status = err.status || 500;
  res.status(status).json({
    error: status === 500 ? 'Sunucu hatası oluştu.' : err.message,
  });
});

// Otomatik yedekleme zamanlayıcısı (Ayarlar > Yedek sekmesinden yönetilir)
require('./modules/backups/backup.service').startScheduler();

const PORT = process.env.PORT || 3001;
const server = app.listen(PORT, () => {
  console.log(`Fabrika Bakım API çalışıyor: http://localhost:${PORT}`);
  if (process.env.NODE_ENV !== 'test') {
    // Güncelleme öncesinde sunucu diskine yüklenmiş eski belgeleri veritabanına aktar
    const { backfillLegacyUploads } = require('./middleware/upload');
    backfillLegacyUploads().catch(err => console.error('Eski yüklemeler taranamadı:', err.message));
  }
});

// Günlük otomatik iş emri üretimi (test ortamında ve DISABLE_WO_CRON=1 iken kapalı)
const { startWorkOrderGenerator } = require('./jobs/work-order-generator');
const stopWorkOrderGenerator = startWorkOrderGenerator();

// Bildirim zamanlayıcısı (test ortamında ve DISABLE_NOTIFICATION_CRON=1 iken kapalı)
const { startNotificationScheduler } = require('./jobs/notification-scheduler');
const stopNotificationScheduler = startNotificationScheduler();

// Denetim günlüğü saklama süresi temizliği (AUDIT_RETENTION_DAYS)
const { startAuditRetention } = require('./jobs/audit-retention');
const stopAuditRetention = startAuditRetention();

// Zarif Kapatma (Graceful Shutdown)
function handleShutdown(signal) {
  console.log(`\n${signal} sinyali alındı. Sunucu güvenle kapatılıyor...`);
  if (typeof stopWorkOrderGenerator === 'function') stopWorkOrderGenerator();
  if (typeof stopNotificationScheduler === 'function') stopNotificationScheduler();
  if (typeof stopAuditRetention === 'function') stopAuditRetention();
  server.close(async () => {
    console.log('HTTP sunucusu kapatıldı.');
    try {
      await pool.end();
      console.log('Veritabanı havuzu bağlantıları kapatıldı.');
    } catch (e) {
      console.error('Havuz kapatılırken hata:', e.message);
    }
    process.exit(0);
  });
}

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

module.exports = { app, server };
