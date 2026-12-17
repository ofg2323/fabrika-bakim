const express = require('express');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { parsePagination, setPaginationHeaders } = require('../../utils/pagination');

const router = express.Router();
router.use(requireAuth);
router.use(requirePermission('audit.view'));

// GET /api/audit-logs/meta — Filtre seçenekleri ve özet güvenlik göstergeleri
router.get('/meta', async (req, res) => {
  const [entityRows, actionRows, summaryRows] = await Promise.all([
    pool.query(
      `SELECT DISTINCT entity_type FROM audit_logs
       WHERE entity_type IS NOT NULL AND entity_type <> ''
       ORDER BY entity_type`
    ),
    pool.query(
      `SELECT DISTINCT action FROM audit_logs
       WHERE action IS NOT NULL AND action <> ''
       ORDER BY action`
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE created_at >= now() - INTERVAL '24 hours')::int AS last_24h,
         COUNT(*) FILTER (
           WHERE action = 'LOGIN_FAILED' AND created_at >= now() - INTERVAL '24 hours'
         )::int AS login_failed_24h,
         COUNT(*) FILTER (
           WHERE action IN ('DELETE', 'ASSET_DELETE', 'MATERIAL_DELETE', 'PURCHASE_DELETE',
                            'PROJECT_DELETE', 'WORK_ORDER_DELETE', 'BACKUP_DELETED')
             AND created_at >= now() - INTERVAL '7 days'
         )::int AS deletes_7d
       FROM audit_logs`
    ),
  ]);

  const summary = summaryRows.rows[0] || {};
  res.json({
    entityTypes: entityRows.rows.map(r => r.entity_type),
    actions: actionRows.rows.map(r => r.action),
    summary: {
      total: summary.total || 0,
      last24h: summary.last_24h || 0,
      loginFailed24h: summary.login_failed_24h || 0,
      deletes7d: summary.deletes_7d || 0,
    },
  });
});

// GET /api/audit-logs — Denetim günlüklerini listele (Yalnızca Yönetici)
router.get('/', async (req, res) => {
  const { entityType, action, userId, startDate, endDate, q } = req.query;
  const { limit, offset } = parsePagination(req.query, 10000, 200);

  let query = 'SELECT * FROM audit_logs WHERE 1=1';
  let countQuery = 'SELECT COUNT(*)::int AS total FROM audit_logs WHERE 1=1';
  const params = [];
  const countParams = [];
  let paramIdx = 1;

  function addFilter(sql, value) {
    query += ` AND ${sql.replace('$?', `$${paramIdx}`)}`;
    countQuery += ` AND ${sql.replace('$?', `$${paramIdx}`)}`;
    params.push(value);
    countParams.push(value);
    paramIdx++;
  }

  if (entityType) {
    addFilter('entity_type = $?', String(entityType).trim());
  }

  if (action) {
    addFilter('action = $?', String(action).trim());
  }

  if (userId) {
    addFilter('user_id = $?', String(userId).trim());
  }

  if (startDate) {
    addFilter('created_at >= $?::date', String(startDate).trim());
  }

  if (endDate) {
    // Bitiş tarihi gün sonuna kadar dahil edilir (YYYY-MM-DD girişi için).
    addFilter("created_at < ($?::date + INTERVAL '1 day')", String(endDate).trim());
  }

  if (q && String(q).trim()) {
    const term = `%${String(q).trim()}%`;
    const clause = `(user_name ILIKE $${paramIdx} OR entity_type ILIKE $${paramIdx} OR action ILIKE $${paramIdx}
      OR COALESCE(entity_id, '') ILIKE $${paramIdx} OR details::text ILIKE $${paramIdx})`;
    query += ` AND ${clause}`;
    countQuery += ` AND ${clause}`;
    params.push(term);
    countParams.push(term);
    paramIdx++;
  }

  const { rows: countRows } = await pool.query(countQuery, countParams);
  const totalCount = countRows[0]?.total || 0;

  query += ` ORDER BY created_at DESC LIMIT $${paramIdx++} OFFSET $${paramIdx++}`;
  params.push(limit, offset);

  const { rows } = await pool.query(query, params);

  setPaginationHeaders(res, totalCount, limit, offset);
  res.json({
    total: totalCount,
    limit,
    offset,
    logs: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      userName: r.user_name,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      details: r.details,
      ipAddress: r.ip_address,
      createdAt: r.created_at,
    })),
  });
});

module.exports = router;
