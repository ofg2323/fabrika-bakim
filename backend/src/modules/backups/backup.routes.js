const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { logAudit, getClientIp } = require('../../utils/audit');
const service = require('./backup.service');

// Geri yükleme için yüklenen dosyalar geçici bir klasöre alınır; işlem bitince silinir.
const RESTORE_TMP_DIR = path.join(os.tmpdir(), 'cmms-restore-uploads');
fs.mkdirSync(RESTORE_TMP_DIR, { recursive: true });

const restoreUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, RESTORE_TMP_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  }),
  fileFilter: (req, file, cb) => {
    const name = String(file.originalname || '').toLowerCase();
    if (!name.endsWith('.dump') && !name.endsWith('.tar.gz')) {
      return cb(new Error('Yalnızca .dump ve .tar.gz yedek dosyaları kabul edilir.'));
    }
    cb(null, true);
  },
  limits: { fileSize: 1024 * 1024 * 1024, files: 2 },
});

const restoreFields = restoreUpload.fields([
  { name: 'dump', maxCount: 1 },
  { name: 'uploads', maxCount: 1 },
]);

function handleRestoreUpload(req, res, next) {
  restoreFields(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    next();
  });
}

function sendRestoreError(res, err) {
  const message = err.message || 'Geri yükleme başarısız.';
  const badRequest = /geçersiz|güvenlik|bulunamadı|kabul edilir|zaten çalışıyor/i.test(message);
  return res.status(badRequest ? 400 : 500).json({ error: message });
}

const router = express.Router();
router.use(requireAuth);
router.use(requirePermission('backups.manage'));

// GET /api/backups/settings — Yedekleme yapılandırması ve son durum
router.get('/settings', async (req, res) => {
  const settings = await service.getSettings();
  const path = await service.resolveBackupDir(settings);
  res.json({ ...settings, path });
});

// PUT /api/backups/settings — Yedekleme yapılandırmasını güncelle
router.put('/settings', async (req, res) => {
  const body = req.body || {};
  const current = await service.getSettings();
  const next = { ...current };

  if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
  if (body.path !== undefined) {
    try {
      next.path = service.validateBackupPath(body.path);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
  if (body.schedule !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.schedule))) {
      return res.status(400).json({ error: 'Saat biçimi HH:MM olmalıdır (örneğin 02:00).' });
    }
    next.schedule = String(body.schedule);
  }
  if (body.retentionDays !== undefined) {
    const n = Number(body.retentionDays);
    if (!Number.isInteger(n) || n < 1 || n > 365) {
      return res.status(400).json({ error: 'Saklama süresi 1 ile 365 gün arasında olmalıdır.' });
    }
    next.retentionDays = n;
  }
  if (body.retentionCount !== undefined) {
    const n = Number(body.retentionCount);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return res.status(400).json({ error: 'Yedek sayısı 1 ile 100 arasında olmalıdır.' });
    }
    next.retentionCount = n;
  }
  if (body.includeUploads !== undefined) next.includeUploads = Boolean(body.includeUploads);

  const normalized = service.normalizeSettings(next);
  await service.saveSettings(normalized);
  await logAudit(pool, {
    userId: req.user?.id,
    userName: req.user?.name,
    action: 'BACKUP_SETTINGS_UPDATED',
    entityType: 'backup',
    details: {
      enabled: normalized.enabled,
      path: normalized.path,
      schedule: normalized.schedule,
      retentionDays: normalized.retentionDays,
      retentionCount: normalized.retentionCount,
      includeUploads: normalized.includeUploads,
    },
    ipAddress: getClientIp(req),
  });

  res.json(normalized);
});

// GET /api/backups — Kayıtlı yedekleri listele
router.get('/', async (req, res) => {
  res.json(await service.listBackups());
});

// POST /api/backups — Manuel yedek oluştur
router.post('/', async (req, res) => {
  try {
    const result = await service.createBackup(req.user, getClientIp(req));
    res.status(201).json(result);
  } catch (err) {
    // Yedekleme hataları (klasör izni, pg_dump bulunamadı, disk dolu ...)
    // genel "Sunucu hatası" mesajı yerine kullanıcıya doğrudan gösterilir.
    const status = err.status || (/zaten çalışıyor/i.test(err.message) ? 409 : 500);
    res.status(status).json({ error: err.message });
  }
});

// GET /api/backups/:name/download — Yedek dosyasını indir
router.get('/:name/download', async (req, res) => {
  const full = await service.backupFilePath(req.params.name);
  res.download(full, path.basename(full));
});

// DELETE /api/backups/:name — Yedek dosyasını sil
router.delete('/:name', async (req, res) => {
  const safe = service.assertBackupName(req.params.name);
  const full = await service.backupFilePath(safe);
  await fs.promises.unlink(full);
  await logAudit(pool, {
    userId: req.user?.id,
    userName: req.user?.name,
    action: 'BACKUP_DELETED',
    entityType: 'backup',
    entityId: safe,
    ipAddress: getClientIp(req),
  });
  res.json({ ok: true, name: safe });
});

// POST /api/backups/:name/restore — Listelenen bir yedeği geri yükle
router.post('/:name/restore', async (req, res) => {
  try {
    const dumpName = service.assertBackupName(req.params.name);
    const dumpPath = await service.backupFilePath(dumpName);

    let uploadsPath = null;
    if (req.body?.uploads) {
      const uploadsName = service.assertBackupName(req.body.uploads);
      if (!uploadsName.startsWith('fabrika-uploads-')) {
        throw new Error('Geçersiz yedek dosyası türü.');
      }
      uploadsPath = await service.backupFilePath(uploadsName);
    }

    const result = await service.restoreBackup(
      { dumpPath, uploadsPath },
      req.user,
      getClientIp(req)
    );
    res.json(result);
  } catch (err) {
    sendRestoreError(res, err);
  }
});

// POST /api/backups/restore-file — Dışarıdan alınmış yedek dosyalarını geri yükle
router.post('/restore-file', handleRestoreUpload, async (req, res) => {
  const dump = req.files?.dump?.[0];
  const uploads = req.files?.uploads?.[0];
  const tempFiles = [];
  if (dump) tempFiles.push(dump.path);
  if (uploads) tempFiles.push(uploads.path);

  if (!dump) {
    for (const file of tempFiles) { try { fs.unlinkSync(file); } catch (err) {} }
    return res.status(400).json({ error: 'Lütfen veritabanı yedek dosyasını (.dump) seçin.' });
  }

  try {
    const result = await service.restoreBackup(
      { dumpPath: dump.path, uploadsPath: uploads?.path || null, tempFiles },
      req.user,
      getClientIp(req)
    );
    res.json(result);
  } catch (err) {
    sendRestoreError(res, err);
  }
});

module.exports = router;
