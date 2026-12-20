const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const pool = require('../db/pool');

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || './uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// CMMS için izin verilen görsel ve teknik belge uzantıları
const ALLOWED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.ico',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.txt',
  '.csv',
  '.zip',
]);

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/pjpeg',
  'image/png',
  'image/webp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/ico',
  'image/x-ico',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/csv',
  'application/csv',
  'application/zip',
  'application/x-zip-compressed',
  'application/octet-stream',
]);

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/pjpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
  'image/ico': '.ico',
  'image/x-ico': '.ico',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/csv': '.csv',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
};

const EXT_TO_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
};

function inferMimeType(filename, provided) {
  const ext = path.extname(filename || '').toLowerCase();
  const fromExt = EXT_TO_MIME[ext];
  if (fromExt) return fromExt;
  if (provided && typeof provided === 'string' && provided.trim()) return provided.trim();
  return 'application/octet-stream';
}

function unlinkDiskSync(filename) {
  if (!filename) return;
  const safeName = path.basename(filename);
  const targetPath = path.join(UPLOAD_DIR, safeName);
  try {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Dosya silinirken hata oluştu:', err.message);
    }
  }
}

// Path traversal korumalı güvenli dosya silme (hem disk hem veritabanı)
async function safeUnlink(filename) {
  if (!filename) return;
  const safeName = path.basename(filename);
  unlinkDiskSync(safeName);
  try {
    await pool.query('DELETE FROM uploaded_files WHERE storage_key = $1', [safeName]);
  } catch (err) {
    console.error('Dosya veritabanından silinirken hata oluştu:', err.message);
  }
}

// Magic Byte (Dosya İmzası) Doğrulama
function verifyMagicBytes(filePath, ext) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (stat.size < 4) return false;

    const fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(16);
    fs.readSync(fd, buffer, 0, 16, 0);
    fs.closeSync(fd);

    const lowerExt = (ext || path.extname(filePath)).toLowerCase();

    // PDF: %PDF (0x25 0x50 0x44 0x46)
    if (lowerExt === '.pdf') {
      return buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46;
    }

    // PNG: 0x89 0x50 0x4E 0x47
    if (lowerExt === '.png') {
      return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47;
    }

    // JPEG / JPG: 0xFF 0xD8 0xFF
    if (lowerExt === '.jpg' || lowerExt === '.jpeg') {
      return buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
    }

    // WEBP: RIFF (0..3) ve WEBP (8..11)
    if (lowerExt === '.webp') {
      const isRiff = buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46;
      const isWebp = buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
      return isRiff && isWebp;
    }

    // ICO: 0x00 0x00 0x01 0x00
    if (lowerExt === '.ico') {
      return buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00;
    }

    // DOCX, XLSX, ZIP: PK (0x50 0x4B 0x03 0x04)
    if (lowerExt === '.docx' || lowerExt === '.xlsx' || lowerExt === '.zip') {
      return buffer[0] === 0x50 && buffer[1] === 0x4B && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07);
    }

    // DOC, XLS: OLE Compound Document (0xD0 0xCF 0x11 0xE0)
    if (lowerExt === '.doc' || lowerExt === '.xls') {
      return buffer[0] === 0xD0 && buffer[1] === 0xCF && buffer[2] === 0x11 && buffer[3] === 0xE0;
    }

    // TXT, CSV: Düz metin (ilk baytlarda null byte içermemeli)
    if (lowerExt === '.txt' || lowerExt === '.csv') {
      for (let i = 0; i < Math.min(stat.size, 16); i++) {
        if (buffer[i] === 0x00) return false;
      }
      return true;
    }

    return false;
  } catch (err) {
    console.error('Magic byte doğrulama hatası:', err.message);
    return false;
  }
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    let ext = path.extname(file.originalname || '').toLowerCase();
    if (!ext && MIME_TO_EXT[file.mimetype]) {
      ext = MIME_TO_EXT[file.mimetype];
    }
    const randomName = crypto.randomBytes(16).toString('hex');
    cb(null, `${Date.now()}-${randomName}${ext}`);
  },
});

function fileFilter(req, file, cb) {
  let ext = path.extname(file.originalname || '').toLowerCase();
  if (!ext && MIME_TO_EXT[file.mimetype]) {
    ext = MIME_TO_EXT[file.mimetype];
  }

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    console.warn(`[Dosya Yükleme Reddedildi] URL: ${req.method} ${req.originalUrl} | Dosya: "${file.originalname}" | Uzantı: "${ext || 'yok'}"`);
    return cb(new Error('Desteklenmeyen dosya uzantısı. Yalnızca görsel (JPG, PNG, WEBP, ICO), teknik belge (PDF, DOC, DOCX, XLS, XLSX, TXT, CSV) ve arşiv (ZIP) dosyaları yüklenebilir.'), false);
  }

  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    console.warn(`[Dosya Yükleme Reddedildi] URL: ${req.method} ${req.originalUrl} | Dosya: "${file.originalname}" | Geçersiz MIME: "${file.mimetype}"`);
    return cb(new Error('Desteklenmeyen dosya türü. Yalnızca geçerli görsel, PDF, Office ve metin belgeleri kabul edilir.'), false);
  }

  cb(null, true);
}

const rawMulter = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100 MB sınır
    files: 5,
  },
});

function collectFiles(req) {
  const files = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) files.push(...req.files);
  if (req.files && typeof req.files === 'object' && !Array.isArray(req.files)) {
    Object.values(req.files).forEach(fArr => {
      if (Array.isArray(fArr)) files.push(...fArr);
      else if (fArr) files.push(fArr);
    });
  }
  return files.filter(Boolean);
}

// Yüklenen dosyaların diskte magic bytes doğrulamasını yapan middleware
function validateMagicBytesMiddleware(req, res, next) {
  const files = collectFiles(req);

  for (const f of files) {
    const ext = path.extname(f.filename || f.originalname || '');
    const isValid = verifyMagicBytes(f.path, ext);
    if (!isValid) {
      unlinkDiskSync(f.filename || path.basename(f.path));
      return res.status(400).json({
        error: `Güvenlik ihlali: "${f.originalname}" dosyasının gerçek içeriği (magic bytes) izin verilen bir görsel veya PDF formatı ile eşleşmiyor.`
      });
    }
  }

  next();
}

async function storeUploadedFile(file, overrideStorageKey = null) {
  const storageKey = overrideStorageKey || file.filename;
  const data = await fs.promises.readFile(file.path);
  const mime = inferMimeType(file.originalname || storageKey, file.mimetype);
  const originalName = file.originalname || storageKey;
  await pool.query(
    `INSERT INTO uploaded_files (storage_key, mime_type, original_name, size_bytes, data)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (storage_key) DO UPDATE
       SET mime_type = EXCLUDED.mime_type,
           original_name = EXCLUDED.original_name,
           size_bytes = EXCLUDED.size_bytes,
           data = EXCLUDED.data`,
    [storageKey, mime, originalName, data.length, data]
  );
  return storageKey;
}

// Doğrulanan geçici dosyaları veritabanına kaydeder ve diskten temizler.
async function persistUploadedFilesMiddleware(req, res, next) {
  const files = collectFiles(req);
  if (!files.length) return next();

  try {
    for (const f of files) {
      await storeUploadedFile(f);
      unlinkDiskSync(f.filename);
    }
    next();
  } catch (err) {
    for (const f of files) unlinkDiskSync(f.filename);
    next(err);
  }
}

// Multer fonksiyonlarını magic byte doğrulaması ve veritabanına kalıcı kayıtla sarmala
const upload = {
  single(fieldName) {
    return [rawMulter.single(fieldName), validateMagicBytesMiddleware, persistUploadedFilesMiddleware];
  },
  array(fieldName, maxCount) {
    return [rawMulter.array(fieldName, maxCount), validateMagicBytesMiddleware, persistUploadedFilesMiddleware];
  },
  fields(fieldsArray) {
    return [rawMulter.fields(fieldsArray), validateMagicBytesMiddleware, persistUploadedFilesMiddleware];
  },
};

// Yalnızca geçici diskte tutulması gereken özel yüklemeler (logo, yedekten belge geri yükleme)
const tempUpload = {
  single(fieldName) {
    return [rawMulter.single(fieldName), validateMagicBytesMiddleware];
  },
  array(fieldName, maxCount) {
    return [rawMulter.array(fieldName, maxCount), validateMagicBytesMiddleware];
  },
  fields(fieldsArray) {
    return [rawMulter.fields(fieldsArray), validateMagicBytesMiddleware];
  },
};

// Bu sunucudaki eski disk dosyalarını (güncelleme öncesi yüklenmiş belgeler) veritabanına aktar
async function backfillLegacyUploads() {
  if (!fs.existsSync(UPLOAD_DIR)) return 0;
  let entries;
  try {
    entries = await fs.promises.readdir(UPLOAD_DIR, { withFileTypes: true });
  } catch (err) {
    console.error('Eski yüklemeler taranamadı:', err.message);
    return 0;
  }

  let migrated = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const key = entry.name;
    if (!key || key.startsWith('.')) continue;
    if (!ALLOWED_EXTENSIONS.has(path.extname(key).toLowerCase())) continue;

    try {
      const exists = await pool.query('SELECT 1 FROM uploaded_files WHERE storage_key = $1', [key]);
      if (exists.rows[0]) continue;
      const fullPath = path.join(UPLOAD_DIR, key);
      const stat = await fs.promises.stat(fullPath);
      if (!stat.isFile() || stat.size === 0) continue;
      const data = await fs.promises.readFile(fullPath);
      await pool.query(
        `INSERT INTO uploaded_files (storage_key, mime_type, original_name, size_bytes, data)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (storage_key) DO NOTHING`,
        [key, inferMimeType(key), key, data.length, data]
      );
      migrated += 1;
    } catch (err) {
      console.error(`Eski yükleme veritabanına aktarılamadı (${key}):`, err.message);
    }
  }
  if (migrated > 0) console.log(`[Bilgi] ${migrated} eski yükleme dosyası veritabanına aktarıldı.`);
  return migrated;
}

module.exports = {
  upload,
  tempUpload,
  safeUnlink,
  verifyMagicBytes,
  inferMimeType,
  storeUploadedFile,
  backfillLegacyUploads,
  UPLOAD_DIR,
};
