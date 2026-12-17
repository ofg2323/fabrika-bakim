const express = require('express');
const pool = require('../../db/pool');
const { requireAuth, requirePermission, userHasPermission } = require('../../middleware/auth');
const { getNextTrackingNo } = require('../../utils/counters');
const { toCamelWorkOrder, isUuid, safeUuid } = require('../../utils/formatters');
const { parsePagination, setPaginationHeaders } = require('../../utils/pagination');
const { logAudit, getClientIp } = require('../../utils/audit');
const { todayStr } = require('../../utils/schedule');
const { generateDueWorkOrders, priorityFor, OPEN_STATUSES } = require('./work-orders.service');
const { notifyWorkOrderAssigned } = require('../notifications/notification.service');

const router = express.Router();
router.use(requireAuth);

const TYPES = ['Periyodik', 'Arıza Sonrası', 'Kestirimci', 'Genel/Diğer'];
const PRIORITIES = ['Düşük', 'Orta', 'Yüksek', 'Kritik'];
const ALL_STATUSES = ['Planlandı', 'Atandı', 'Devam Ediyor', 'Tamamlandı', 'İptal'];

const TRANSITIONS = {
  'Planlandı': ['Atandı', 'Devam Ediyor', 'İptal'],
  'Atandı': ['Planlandı', 'Devam Ediyor', 'İptal'],
  'Devam Ediyor': ['Tamamlandı', 'İptal'],
  'Tamamlandı': ['Devam Ediyor', 'Planlandı'],
  'İptal': ['Planlandı'],
};

// Sabit durum listesi SQL içine gömülür; kullanıcı girdisi değildir.
const OPEN_SQL = `('Planlandı', 'Atandı', 'Devam Ediyor')`;

const BASE_SELECT = `
  SELECT wo.*,
         a.name AS asset_name,
         a.asset_code,
         a.location,
         a.criticality,
         a.group_id,
         g.name AS group_name,
         u.name AS assigned_to_name,
         cu.name AS created_by_name,
         mr.tracking_no AS maintenance_tracking_no,
         (wo.status IN ${OPEN_SQL}
          AND COALESCE(wo.due_date, wo.planned_date) < CURRENT_DATE) AS is_overdue,
         GREATEST(0, CURRENT_DATE - COALESCE(wo.due_date, wo.planned_date)) AS days_overdue
    FROM work_orders wo
    JOIN assets a ON a.id = wo.asset_id
    LEFT JOIN asset_groups g ON g.id = a.group_id
    LEFT JOIN users u ON u.id = wo.assigned_to
    LEFT JOIN users cu ON cu.id = wo.created_by
    LEFT JOIN maintenance_records mr ON mr.id = wo.maintenance_record_id
`;

function dateOnly(value) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function isManager(req) {
  return userHasPermission(req.user, 'work_orders.manage_all');
}

async function logEvent(client, workOrderId, req, { action, fromStatus = null, toStatus = null, note = null }) {
  await client.query(
    `INSERT INTO work_order_events (work_order_id, user_id, user_name, action, from_status, to_status, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [workOrderId, req.user?.id || null, req.user?.name || 'Sistem', action, fromStatus, toStatus, note]
  );
}

async function fetchWorkOrder(id) {
  const { rows } = await pool.query(`${BASE_SELECT} WHERE wo.id = $1`, [id]);
  return rows[0] || null;
}

router.param('id', (req, res, next, id) => {
  if (!isUuid(id)) {
    return res.status(404).json({ error: 'İş emri bulunamadı.' });
  }
  next();
});

// GET /api/work-orders/stats — panel/sekme sayaçları
router.get('/stats', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = ANY($1::text[]))::int AS open,
       COUNT(*) FILTER (WHERE status = ANY($1::text[]) AND assigned_to = $2)::int AS mine,
       COUNT(*) FILTER (WHERE status = ANY($1::text[])
                          AND COALESCE(due_date, planned_date) < CURRENT_DATE)::int AS overdue,
       COUNT(*) FILTER (WHERE status = 'Planlandı')::int AS planned,
       COUNT(*) FILTER (WHERE status = 'Atandı')::int AS assigned,
       COUNT(*) FILTER (WHERE status = 'Devam Ediyor')::int AS in_progress,
       COUNT(*) FILTER (WHERE status = 'Tamamlandı')::int AS completed,
       COUNT(*) FILTER (WHERE status = 'İptal')::int AS cancelled,
       COUNT(*) FILTER (WHERE status = ANY($1::text[]) AND assigned_to IS NULL)::int AS unassigned
     FROM work_orders`,
    [OPEN_STATUSES, req.user.id]
  );
  const r = rows[0] || {};
  res.json({
    open: r.open || 0,
    mine: r.mine || 0,
    overdue: r.overdue || 0,
    planned: r.planned || 0,
    assigned: r.assigned || 0,
    inProgress: r.in_progress || 0,
    completed: r.completed || 0,
    cancelled: r.cancelled || 0,
    unassigned: r.unassigned || 0,
  });
});

// GET /api/work-orders — filtreli liste
router.get('/', async (req, res) => {
  const { status, assignedTo, assetId, groupId, criticality, type, priority, from, to, q } = req.query;
  const { limit, offset } = parsePagination(req.query, 10000, 200);

  const params = [];
  let idx = 1;
  let where = ' WHERE 1=1';

  if (status === 'open') {
    where += ` AND wo.status IN ${OPEN_SQL}`;
  } else if (status === 'overdue') {
    where += ` AND wo.status IN ${OPEN_SQL} AND COALESCE(wo.due_date, wo.planned_date) < CURRENT_DATE`;
  } else if (status && ALL_STATUSES.includes(status)) {
    where += ` AND wo.status = $${idx++}`;
    params.push(status);
  }

  if (assignedTo === 'me') {
    where += ` AND wo.assigned_to = $${idx++}`;
    params.push(req.user.id);
  } else if (assignedTo === 'unassigned') {
    where += ` AND wo.assigned_to IS NULL`;
  } else if (assignedTo && isUuid(assignedTo)) {
    where += ` AND wo.assigned_to = $${idx++}`;
    params.push(assignedTo);
  }

  if (assetId && isUuid(assetId)) {
    where += ` AND wo.asset_id = $${idx++}`;
    params.push(assetId);
  }
  if (groupId && isUuid(groupId)) {
    where += ` AND a.group_id = $${idx++}`;
    params.push(groupId);
  }
  if (criticality && ['A', 'B', 'C'].includes(criticality)) {
    where += ` AND a.criticality = $${idx++}`;
    params.push(criticality);
  }
  if (type && TYPES.includes(type)) {
    where += ` AND wo.type = $${idx++}`;
    params.push(type);
  }
  if (priority && PRIORITIES.includes(priority)) {
    where += ` AND wo.priority = $${idx++}`;
    params.push(priority);
  }
  if (from) {
    where += ` AND wo.planned_date >= $${idx++}`;
    params.push(from);
  }
  if (to) {
    where += ` AND wo.planned_date <= $${idx++}`;
    params.push(to);
  }
  if (q && q.trim()) {
    where += ` AND (wo.tracking_no ILIKE $${idx} OR a.name ILIKE $${idx} OR COALESCE(wo.notes, '') ILIKE $${idx})`;
    params.push(`%${q.trim()}%`);
    idx++;
  }

  const order = `
    ORDER BY CASE WHEN wo.status IN ${OPEN_SQL} THEN 0 ELSE 1 END,
             CASE wo.priority WHEN 'Kritik' THEN 0 WHEN 'Yüksek' THEN 1 WHEN 'Orta' THEN 2 ELSE 3 END,
             COALESCE(wo.due_date, wo.planned_date) ASC,
             wo.created_at DESC
  `;

  const countQuery = `
    SELECT COUNT(*)::int AS total
      FROM work_orders wo
      JOIN assets a ON a.id = wo.asset_id
      ${where}
  `;
  const { rows: countRows } = await pool.query(countQuery, params);

  const { rows } = await pool.query(
    `${BASE_SELECT} ${where} ${order} LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  setPaginationHeaders(res, countRows[0]?.total || 0, limit, offset);
  res.json(rows.map(toCamelWorkOrder));
});

// GET /api/work-orders/:id — detay + durum geçmişi
router.get('/:id', async (req, res) => {
  const row = await fetchWorkOrder(req.params.id);
  if (!row) return res.status(404).json({ error: 'İş emri bulunamadı.' });

  const { rows: events } = await pool.query(
    `SELECT id, action, from_status, to_status, note, user_name, created_at
       FROM work_order_events
      WHERE work_order_id = $1
      ORDER BY created_at DESC`,
    [req.params.id]
  );

  const formatted = toCamelWorkOrder(row);
  formatted.events = events.map((e) => ({
    id: e.id,
    action: e.action,
    fromStatus: e.from_status,
    toStatus: e.to_status,
    note: e.note || '',
    userName: e.user_name || '',
    createdAt: e.created_at,
  }));
  res.json(formatted);
});

// POST /api/work-orders — manuel iş emri oluştur
router.post('/', requirePermission('work_orders.manage', 'work_orders.manage_all'), async (req, res) => {
  const b = req.body || {};
  if (!b.assetId || !isUuid(b.assetId)) {
    return res.status(400).json({ error: 'Geçerli bir varlık seçilmelidir.' });
  }

  const plannedDate = dateOnly(b.plannedDate) || todayStr();
  const type = TYPES.includes(b.type) ? b.type : 'Periyodik';
  if (b.type && !TYPES.includes(b.type)) {
    return res.status(400).json({ error: 'Geçersiz iş emri tipi.' });
  }
  if (b.priority && !PRIORITIES.includes(b.priority)) {
    return res.status(400).json({ error: 'Geçersiz öncelik değeri.' });
  }

  const { rows: assetRows } = await pool.query(
    `SELECT a.id, a.name, a.criticality, g.checklist
       FROM assets a
       LEFT JOIN asset_groups g ON g.id = a.group_id
      WHERE a.id = $1`,
    [b.assetId]
  );
  if (!assetRows[0]) return res.status(404).json({ error: 'Varlık bulunamadı.' });
  const asset = assetRows[0];

  // Teknisyen yalnızca kendisine iş emri açabilir.
  let assignedTo = safeUuid(b.assignedTo);
  if (!isManager(req)) assignedTo = req.user.id;

  const priority = b.priority
    || priorityFor(asset.criticality, dateOnly(b.dueDate), todayStr());
  const checklist = Array.isArray(b.checklist)
    ? b.checklist
    : (Array.isArray(asset.checklist) ? asset.checklist : []);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const trackingNo = await getNextTrackingNo('wo', client);
    const { rows } = await client.query(
      `INSERT INTO work_orders (
         tracking_no, asset_id, type, status, priority, source, assigned_to, created_by,
         planned_date, due_date, checklist, notes
       ) VALUES ($1, $2, $3, $4, $5, 'Manuel', $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        trackingNo,
        asset.id,
        type,
        assignedTo ? 'Atandı' : 'Planlandı',
        priority,
        assignedTo,
        req.user.id,
        plannedDate,
        dateOnly(b.dueDate),
        JSON.stringify(checklist),
        b.notes ? String(b.notes).trim() : null,
      ]
    );

    await logEvent(client, rows[0].id, req, {
      action: 'create',
      toStatus: rows[0].status,
      note: `Manuel oluşturuldu — planlanan ${plannedDate}`,
    });
    await client.query('COMMIT');

    if (assignedTo) {
      notifyWorkOrderAssigned(rows[0].id).catch((err) => {
        console.error('İş emri atama bildirimi kuyruğa yazılamadı:', err.message);
      });
    }

    const full = await fetchWorkOrder(rows[0].id);
    res.status(201).json(toCamelWorkOrder(full));
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.code === '23505') {
      return res.status(409).json({ error: 'Bu varlık için aynı tipte açık bir iş emri zaten var.' });
    }
    throw e;
  } finally {
    client.release();
  }
});

// PUT /api/work-orders/:id — plan/öncelik/atama/not güncelle
router.put('/:id', requirePermission('work_orders.manage', 'work_orders.manage_all'), async (req, res) => {
  const b = req.body || {};
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: existingRows } = await client.query(
      'SELECT * FROM work_orders WHERE id = $1 FOR UPDATE',
      [req.params.id]
    );
    const wo = existingRows[0];
    if (!wo) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'İş emri bulunamadı.' });
    }
    if (!isManager(req) && wo.assigned_to && wo.assigned_to !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Bu iş emrini düzenleme yetkiniz yok.' });
    }

    if (b.type && !TYPES.includes(b.type)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Geçersiz iş emri tipi.' });
    }
    if (b.priority && !PRIORITIES.includes(b.priority)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Geçersiz öncelik değeri.' });
    }
    const plannedDate = b.plannedDate !== undefined ? dateOnly(b.plannedDate) : dateOnly(wo.planned_date);
    if (b.plannedDate !== undefined && !plannedDate) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Planlanan tarih geçersiz.' });
    }
    const dueDate = b.dueDate !== undefined ? dateOnly(b.dueDate) : wo.due_date;

    let assignedTo = b.assignedTo !== undefined ? safeUuid(b.assignedTo) : wo.assigned_to;
    if (!isManager(req)) assignedTo = req.user.id;

    let status = wo.status;
    if (assignedTo && status === 'Planlandı') status = 'Atandı';
    if (!assignedTo && status === 'Atandı') status = 'Planlandı';

    const { rows } = await client.query(
      `UPDATE work_orders
          SET type = $1,
              priority = $2,
              planned_date = $3,
              due_date = $4,
              assigned_to = $5,
              status = $6,
              notes = $7,
              checklist = $8,
              checklist_results = $9,
              updated_at = now()
        WHERE id = $10
        RETURNING *`,
      [
        b.type || wo.type,
        b.priority || wo.priority,
        plannedDate,
        dueDate,
        assignedTo,
        status,
        b.notes !== undefined ? (b.notes ? String(b.notes).trim() : null) : wo.notes,
        JSON.stringify(Array.isArray(b.checklist) ? b.checklist : (wo.checklist || [])),
        JSON.stringify(Array.isArray(b.checklistResults) ? b.checklistResults : (wo.checklist_results || [])),
        wo.id,
      ]
    );

    await logEvent(client, wo.id, req, {
      action: assignedTo !== wo.assigned_to ? 'assign' : 'update',
      fromStatus: wo.status,
      toStatus: rows[0].status,
      note: assignedTo !== wo.assigned_to ? 'Atama güncellendi.' : 'İş emri güncellendi.',
    });
    await client.query('COMMIT');

    if (assignedTo && assignedTo !== wo.assigned_to) {
      notifyWorkOrderAssigned(wo.id).catch((err) => {
        console.error('İş emri atama bildirimi kuyruğa yazılamadı:', err.message);
      });
    }

    const full = await fetchWorkOrder(wo.id);
    res.json(toCamelWorkOrder(full));
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.code === '23505') {
      return res.status(409).json({ error: 'Bu varlık için aynı tipte açık bir iş emri zaten var.' });
    }
    throw e;
  } finally {
    client.release();
  }
});

// PATCH /api/work-orders/:id/assign — yeniden atama
router.patch('/:id/assign', requirePermission('work_orders.manage', 'work_orders.manage_all'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: existingRows } = await client.query(
      'SELECT * FROM work_orders WHERE id = $1 FOR UPDATE',
      [req.params.id]
    );
    const wo = existingRows[0];
    if (!wo) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'İş emri bulunamadı.' });
    }

    let assignedTo = safeUuid(req.body?.assignedTo);
    if (!isManager(req)) assignedTo = req.user.id;

    let status = wo.status;
    if (assignedTo && status === 'Planlandı') status = 'Atandı';
    if (!assignedTo && status === 'Atandı') status = 'Planlandı';

    await client.query(
      `UPDATE work_orders SET assigned_to = $1, status = $2, updated_at = now() WHERE id = $3`,
      [assignedTo, status, wo.id]
    );
    await logEvent(client, wo.id, req, {
      action: 'assign',
      fromStatus: wo.status,
      toStatus: status,
      note: assignedTo ? 'İş emri atandı.' : 'Atama kaldırıldı.',
    });
    await client.query('COMMIT');

    if (assignedTo && assignedTo !== wo.assigned_to) {
      notifyWorkOrderAssigned(wo.id).catch((err) => {
        console.error('İş emri atama bildirimi kuyruğa yazılamadı:', err.message);
      });
    }

    const full = await fetchWorkOrder(wo.id);
    res.json(toCamelWorkOrder(full));
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// PATCH /api/work-orders/:id/status — başlat / tamamla / iptal / yeniden aç
router.patch('/:id/status', requirePermission('work_orders.manage', 'work_orders.manage_all'), async (req, res) => {
  const target = req.body?.status;
  const note = req.body?.note ? String(req.body.note).trim() : null;

  if (!ALL_STATUSES.includes(target)) {
    return res.status(400).json({ error: 'Geçersiz durum değeri.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: existingRows } = await client.query(
      'SELECT * FROM work_orders WHERE id = $1 FOR UPDATE',
      [req.params.id]
    );
    const wo = existingRows[0];
    if (!wo) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'İş emri bulunamadı.' });
    }

    if (target === wo.status) {
      await client.query('ROLLBACK');
      const full = await fetchWorkOrder(wo.id);
      return res.json(toCamelWorkOrder(full));
    }

    if (!TRANSITIONS[wo.status]?.includes(target)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `Geçersiz durum geçişi: ${wo.status} → ${target}.`,
      });
    }

    if (!isManager(req)) {
      const owns = !wo.assigned_to || wo.assigned_to === req.user.id;
      if (!owns) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Bu iş emri size atanmadığı için işlem yapamazsınız.' });
      }
      if (target === 'İptal' || wo.status === 'Tamamlandı' || wo.status === 'İptal') {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'İptal ve yeniden açma işlemleri yalnızca yönetici tarafından yapılabilir.' });
      }
    }

    if (target === 'Atandı' && !wo.assigned_to) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Atamak için önce bir teknisyen seçilmelidir.' });
    }

    let maintenanceRecordId = wo.maintenance_record_id;
    if (req.body?.maintenanceRecordId !== undefined && req.body.maintenanceRecordId !== null) {
      if (!isUuid(req.body.maintenanceRecordId)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Geçersiz bakım kaydı kimliği.' });
      }
      const { rows: mrRows } = await client.query(
        'SELECT id, asset_id FROM maintenance_records WHERE id = $1',
        [req.body.maintenanceRecordId]
      );
      if (!mrRows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Bakım kaydı bulunamadı.' });
      }
      if (mrRows[0].asset_id !== wo.asset_id) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Bakım kaydı iş emrinin varlığıyla eşleşmiyor.' });
      }
      maintenanceRecordId = mrRows[0].id;
    }

    let startedAt = wo.started_at;
    let completedAt = wo.completed_at;
    let cancelledAt = wo.cancelled_at;
    let cancelReason = wo.cancel_reason;
    let assignedTo = wo.assigned_to;

    if (target === 'Devam Ediyor') {
      startedAt = startedAt || new Date();
      completedAt = null;
      cancelledAt = null;
      cancelReason = null;
      if (!assignedTo) assignedTo = req.user.id;
    } else if (target === 'Tamamlandı') {
      startedAt = startedAt || new Date();
      completedAt = new Date();
      cancelledAt = null;
      cancelReason = null;
      if (!assignedTo) assignedTo = req.user.id;
    } else if (target === 'İptal') {
      cancelledAt = new Date();
      cancelReason = note;
    } else if (target === 'Planlandı') {
      startedAt = null;
      completedAt = null;
      cancelledAt = null;
      cancelReason = null;
      maintenanceRecordId = null;
    } else if (target === 'Atandı') {
      completedAt = null;
      cancelledAt = null;
      cancelReason = null;
    }

    const { rows } = await client.query(
      `UPDATE work_orders
          SET status = $1,
              started_at = $2,
              completed_at = $3,
              cancelled_at = $4,
              cancel_reason = $5,
              assigned_to = $6,
              maintenance_record_id = $7,
              updated_at = now()
        WHERE id = $8
        RETURNING *`,
      [target, startedAt, completedAt, cancelledAt, cancelReason, assignedTo, maintenanceRecordId, wo.id]
    );

    await logEvent(client, wo.id, req, {
      action: 'status',
      fromStatus: wo.status,
      toStatus: target,
      note: note || `Durum ${wo.status} → ${target}`,
    });
    await client.query('COMMIT');

    const full = await fetchWorkOrder(rows[0].id);
    res.json(toCamelWorkOrder(full));
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// POST /api/work-orders/:id/postpone — ertele
router.post('/:id/postpone', requirePermission('work_orders.manage', 'work_orders.manage_all'), async (req, res) => {
  const newDate = dateOnly(req.body?.newDate);
  const reason = req.body?.reason ? String(req.body.reason).trim() : null;
  if (!newDate) {
    return res.status(400).json({ error: 'Yeni planlanan tarih geçersiz.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: existingRows } = await client.query(
      'SELECT * FROM work_orders WHERE id = $1 FOR UPDATE',
      [req.params.id]
    );
    const wo = existingRows[0];
    if (!wo) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'İş emri bulunamadı.' });
    }
    if (!OPEN_STATUSES.includes(wo.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Yalnızca açık iş emirleri ertelenebilir.' });
    }
    if (!isManager(req) && wo.assigned_to && wo.assigned_to !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Bu iş emrini erteleme yetkiniz yok.' });
    }
    if (String(wo.planned_date).slice(0, 10) === newDate) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Yeni tarih mevcut planlanan tarihle aynı.' });
    }

    await client.query(
      `UPDATE work_orders
          SET planned_date = $1,
              postponed_count = postponed_count + 1,
              last_postponed_at = now(),
              updated_at = now()
        WHERE id = $2`,
      [newDate, wo.id]
    );

    await logEvent(client, wo.id, req, {
      action: 'postpone',
      fromStatus: wo.status,
      toStatus: wo.status,
      note: `${String(wo.planned_date).slice(0, 10)} → ${newDate}${reason ? ` — ${reason}` : ''}`,
    });
    await client.query('COMMIT');

    const full = await fetchWorkOrder(wo.id);
    res.json(toCamelWorkOrder(full));
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// POST /api/work-orders/generate — vadesi gelenler için toplu üretim
router.post('/generate', requirePermission('work_orders.generate'), async (req, res) => {
  const horizonDays = req.body?.horizonDays !== undefined ? req.body.horizonDays : 7;
  const result = await generateDueWorkOrders({
    horizonDays,
    userId: req.user.id,
    userName: req.user.name,
  });

  await logAudit(pool, {
    userId: req.user.id,
    userName: req.user.name,
    action: 'WORK_ORDER_GENERATE',
    entityType: 'work_orders',
    details: { created: result.created, skipped: result.skipped, horizonDays: result.horizonDays },
    ipAddress: getClientIp(req),
  });

  res.json(result);
});

// DELETE /api/work-orders/:id
router.delete('/:id', requirePermission('work_orders.delete'), async (req, res) => {
  const { rows } = await pool.query('SELECT id, tracking_no, asset_id FROM work_orders WHERE id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'İş emri bulunamadı.' });

  await pool.query('DELETE FROM work_orders WHERE id = $1', [req.params.id]);

  await logAudit(pool, {
    userId: req.user.id,
    userName: req.user.name,
    action: 'WORK_ORDER_DELETE',
    entityType: 'work_orders',
    entityId: rows[0].id,
    details: { trackingNo: rows[0].tracking_no, assetId: rows[0].asset_id },
    ipAddress: getClientIp(req),
  });

  res.status(204).end();
});

module.exports = router;
