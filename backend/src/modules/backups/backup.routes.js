const express = require('express');
const fs = require('fs');
const path = require('path');
const pool = require('../../db/pool');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { logAudit, getClientIp } = require('../../utils/audit');
const service = require('./backup.service');

const router = express.Router();
router.use(requireAuth);
router.use(requireRole('Yönetici'));

// GET /api/backups/settings — Yedekleme yapılandırması ve son durum
router.get('/settings', async (req, res) => {
  res.json(await service.getSettings());
});

// PUT /api/backups/settings — Yedekleme yapılandırmasını güncelle
router.put('/settings', async (req, res) => {
  const body = req.body || {};
  const current = await service.getSettings();
  const next = { ...current };

  if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
  if (body.path !== undefined) next.path = service.validateBackupPath(body.path);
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
  const result = await service.createBackup(req.user, getClientIp(req));
  res.status(201).json(result);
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

module.exports = router;
