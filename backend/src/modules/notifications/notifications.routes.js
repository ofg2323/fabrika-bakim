// P2: Bildirim yönetimi uçları.
//
// Tüm uçlar yönetici yetkisi ister. Ayarlar `notification_settings`,
// gönderim geçmişi `notification_outbox` tablolarında tutulur.
'use strict';

const express = require('express');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { isUuid } = require('../../utils/formatters');
const { parsePagination, setPaginationHeaders } = require('../../utils/pagination');
const { logAudit, getClientIp } = require('../../utils/audit');
const { getSettings, saveSettings, maskSettings } = require('./notification.config');
const service = require('./notification.service');

const router = express.Router();
router.use(requireAuth);
router.use(requirePermission('notifications.manage'));

router.param('id', (req, res, next, id) => {
  if (!isUuid(id)) return res.status(404).json({ error: 'Bildirim kaydı bulunamadı.' });
  next();
});

// GET /api/notifications/settings — maskelenmiş ayarlar
router.get('/settings', async (req, res) => {
  const settings = await getSettings();
  res.json(maskSettings(settings));
});

// PUT /api/notifications/settings — ayarları kaydet
router.put('/settings', async (req, res) => {
  const saved = await saveSettings(req.body || {});
  await logAudit(pool, {
    userId: req.user.id,
    userName: req.user.name,
    action: 'UPDATE',
    entityType: 'notification_settings',
    entityId: null,
    details: {
      enabled: saved.enabled,
      smtpHost: saved.smtp.host,
      rules: Object.fromEntries(Object.entries(saved.rules).map(([k, v]) => [k, v.enabled])),
      summary: { daily: saved.summary.dailyEnabled, weekly: saved.summary.weeklyEnabled },
    },
    ipAddress: getClientIp(req),
  });
  res.json(maskSettings(saved));
});

// GET /api/notifications/status — kanal ve kuyruk durumu
router.get('/status', async (req, res) => {
  res.json(await service.getNotificationStatus());
});

// GET /api/notifications/outbox — gönderim geçmişi
router.get('/outbox', async (req, res) => {
  const { limit, offset } = parsePagination(req.query, 100, 200);
  const where = [];
  const values = [];
  let idx = 1;

  const status = String(req.query.status || '').trim();
  if (['Bekliyor', 'Gönderildi', 'Hata', 'İptal'].includes(status)) {
    where.push(`status = $${idx++}`);
    values.push(status);
  }
  const kind = String(req.query.kind || '').trim();
  if (kind) {
    where.push(`kind = $${idx++}`);
    values.push(kind);
  }
  const q = String(req.query.q || '').trim();
  if (q) {
    where.push(`(recipient ILIKE $${idx} OR subject ILIKE $${idx} OR COALESCE(recipient_name,'') ILIKE $${idx})`);
    values.push(`%${q}%`);
    idx += 1;
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { rows: countRows } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM notification_outbox ${whereSql}`,
    values
  );
  const { rows } = await pool.query(
    `SELECT id, kind, channel, recipient, recipient_name, subject, status, attempts, max_attempts,
            last_error, scheduled_at, sent_at, created_at, entity_type, entity_id
       FROM notification_outbox
       ${whereSql}
      ORDER BY created_at DESC
      LIMIT $${idx++} OFFSET $${idx++}`,
    [...values, limit, offset]
  );

  setPaginationHeaders(res, countRows[0]?.total || 0, limit, offset);
  res.json(rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    channel: r.channel,
    recipient: r.recipient,
    recipientName: r.recipient_name || '',
    subject: r.subject,
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    lastError: r.last_error || '',
    scheduledAt: r.scheduled_at,
    sentAt: r.sent_at,
    createdAt: r.created_at,
    entityType: r.entity_type,
    entityId: r.entity_id,
  })));
});

// POST /api/notifications/outbox/:id/retry — başarısız kaydı yeniden kuyruğa al
router.post('/outbox/:id/retry', async (req, res) => {
  const { rows } = await pool.query(
    `UPDATE notification_outbox
        SET status = 'Bekliyor', attempts = 0, last_error = NULL, scheduled_at = now()
      WHERE id = $1
      RETURNING id`,
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Bildirim kaydı bulunamadı.' });
  res.json({ ok: true, id: rows[0].id });
});

// DELETE /api/notifications/outbox/:id — geçmiş kaydını sil
router.delete('/outbox/:id', async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM notification_outbox WHERE id = $1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ error: 'Bildirim kaydı bulunamadı.' });
  res.status(204).end();
});

// POST /api/notifications/test-email — SMTP testi
router.post('/test-email', async (req, res) => {
  const to = req.body?.to;
  const result = await service.sendTestEmail(to);
  res.json(result);
});

// POST /api/notifications/scan — kuralları tarayıp kuyruğa yaz ve gönder
router.post('/scan', async (req, res) => {
  const result = await service.runScan({ process: req.body?.process !== false });
  res.json(result);
});

// POST /api/notifications/process — bekleyen kuyruğu gönder
router.post('/process', async (req, res) => {
  res.json(await service.processOutbox({ limit: 50 }));
});

// POST /api/notifications/summary — günlük/haftalık özeti hemen gönder
router.post('/summary', async (req, res) => {
  const type = req.body?.type === 'weekly' ? 'weekly' : 'daily';
  res.json(await service.sendSummary(type, { force: true }));
});

module.exports = router;
