// P6: Yönetici kullanıcı hareketi bildirimleri uçları.
//
// Yönetici dışındaki kullanıcıların modüllerde yaptığı başarılı değişiklikler
// `activity_notifications` tablosundan listelenir, okundu işaretlenir.
// Tüm uçlar yönetici onay bildirimleriyle aynı yetkiyi (`fault_approvals.manage`) ister.
'use strict';

const express = require('express');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { isUuid } = require('../../utils/formatters');
const { parsePagination, setPaginationHeaders } = require('../../utils/pagination');
const { toCamelActivityNotification } = require('./activity-notifications.service');

const router = express.Router();
router.use(requireAuth);
router.use(requirePermission('fault_approvals.manage'));

const SELECT_BASE = `
  SELECT a.*, COUNT(*) OVER() AS full_count
  FROM activity_notifications a
`;

// GET /api/activity-notifications — Kullanıcı hareketleri listesi
router.get('/', async (req, res) => {
  const { unread, module: moduleFilter, q } = req.query;
  const { limit, offset } = parsePagination(req.query, 10000, 200);

  let query = SELECT_BASE + ` WHERE 1=1`;
  const params = [];
  let idx = 1;

  if (unread === 'true' || unread === '1') {
    query += ` AND a.read_at IS NULL`;
  }

  if (moduleFilter && String(moduleFilter).trim()) {
    query += ` AND a.module = $${idx++}`;
    params.push(String(moduleFilter).trim());
  }

  if (q && String(q).trim()) {
    query += ` AND (a.title ILIKE $${idx} OR a.message ILIKE $${idx} OR a.actor_name ILIKE $${idx} OR a.module_label ILIKE $${idx})`;
    params.push(`%${String(q).trim()}%`);
    idx += 1;
  }

  query += ` ORDER BY a.created_at DESC, a.id DESC LIMIT $${idx++} OFFSET $${idx++}`;
  params.push(limit, offset);

  const { rows } = await pool.query(query, params);
  const total = rows[0]?.full_count !== undefined ? parseInt(rows[0].full_count, 10) : rows.length;
  setPaginationHeaders(res, total, limit, offset);
  res.json(rows.map(toCamelActivityNotification));
});

// POST /api/activity-notifications/read-all — Tüm hareketleri okundu işaretle
router.post('/read-all', async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE activity_notifications
     SET read_at = now()
     WHERE read_at IS NULL`
  );
  res.json({ updated: rowCount || 0 });
});

// PATCH /api/activity-notifications/:id/read — Tek hareketi okundu işaretle
router.patch('/:id/read', async (req, res) => {
  const { id } = req.params;
  if (!isUuid(id)) {
    return res.status(404).json({ error: 'Bildirim bulunamadı.' });
  }

  const { rows } = await pool.query(
    `UPDATE activity_notifications
     SET read_at = COALESCE(read_at, now())
     WHERE id = $1
     RETURNING *`,
    [id]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Bildirim bulunamadı.' });
  }
  res.json(toCamelActivityNotification(rows[0]));
});

module.exports = router;
