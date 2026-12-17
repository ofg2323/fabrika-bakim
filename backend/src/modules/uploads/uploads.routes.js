const express = require('express');
const fs = require('fs');
const path = require('path');
const pool = require('../../db/pool');
const { upload, safeUnlink, UPLOAD_DIR } = require('../../middleware/upload');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { logAudit, getClientIp } = require('../../utils/audit');

const router = express.Router();
router.use(requireAuth);
router.use(requirePermission('backups.manage'));

// Eksik belgelerin aynı storage anahtarıyla yeniden yüklenmesi için aranacak tablolar.
// Tablo/sütun adları sabittir; istekten SQL'e veri aktarılmaz.
const STORAGE_LOCATIONS = [
  { table: 'asset_attachments', column: 'storage_key', nameColumn: 'name', entityType: 'asset_attachment' },
  { table: 'fault_attachments', column: 'storage_key', nameColumn: 'name', entityType: 'fault_attachment' },
  { table: 'maintenance_attachments', column: 'storage_key', nameColumn: 'name', entityType: 'maintenance_attachment' },
  { table: 'inspection_certificates', column: 'storage_key', nameColumn: 'name', entityType: 'inspection_certificate' },
  { table: 'ext_maint_certificates', column: 'storage_key', nameColumn: 'name', entityType: 'ext_maintenance_certificate' },
  { table: 'calibration_certificates', column: 'storage_key', nameColumn: 'name', entityType: 'calibration_certificate' },
  { table: 'project_quotes', column: 'file_storage_key', nameColumn: 'file_name', entityType: 'project_quote' },
];

const SAFE_STORAGE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Diskten silinmiş ama veritabanında kaydı duran bir belgeyi yeniden yükler.
 * Dosya adı (storage key) korunur; böylece tüm modüllerdeki mevcut bağlantılar değişmeden çalışır.
 */
router.post('/restore', ...upload.single('file'), async (req, res) => {
  const storageKey = String(req.body?.storageKey || '').trim();
  const uploaded = req.file;

  const reject = (status, error) => {
    if (uploaded) safeUnlink(uploaded.filename);
    return res.status(status).json({ error });
  };

  if (!SAFE_STORAGE_KEY.test(storageKey) || storageKey.includes('..') || path.basename(storageKey) !== storageKey) {
    return reject(400, 'Geçersiz dosya anahtarı.');
  }
  if (!uploaded) {
    return reject(400, 'Lütfen yüklenecek dosyayı seçin.');
  }

  const targetExt = path.extname(storageKey).toLowerCase();
  const uploadedExt = path.extname(uploaded.originalname || uploaded.filename).toLowerCase();
  if (!targetExt || targetExt !== uploadedExt) {
    return reject(400, `Yedek dosyasının uzantısı "${targetExt}" olmalıdır.`);
  }

  let found = null;
  for (const location of STORAGE_LOCATIONS) {
    const result = await pool.query(
      `SELECT id, ${location.nameColumn} AS name FROM ${location.table} WHERE ${location.column} = $1 LIMIT 1`,
      [storageKey]
    );
    if (result.rows[0]) {
      found = { ...location, ...result.rows[0] };
      break;
    }
  }
  if (!found) {
    return reject(404, 'Bu dosya anahtarı kayıtlı bir belgeye ait değil.');
  }

  const targetPath = path.join(UPLOAD_DIR, path.basename(storageKey));
  try {
    fs.copyFileSync(uploaded.path, targetPath);
    safeUnlink(uploaded.filename);
  } catch (err) {
    safeUnlink(uploaded.filename);
    console.error('Belge yeniden yüklenemedi:', err.message);
    return res.status(500).json({ error: 'Dosya sunucuya kaydedilemedi.' });
  }

  await logAudit(pool, {
    userId: req.user?.id,
    userName: req.user?.name,
    action: 'RESTORE_ATTACHMENT',
    entityType: found.entityType,
    entityId: found.id,
    details: { storageKey, name: found.name },
    ipAddress: getClientIp(req),
  });

  return res.json({
    ok: true,
    storageKey,
    name: found.name,
    url: `/uploads/${encodeURIComponent(storageKey)}`,
  });
});

module.exports = router;
