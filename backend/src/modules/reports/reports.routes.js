// P2: Raporlama & Analitik
//
// Tüm uçlar salt okunurdur ve tarih aralığı ile filtrelenir.
// Tarih aralığı verilmezse son 30 gün kullanılır; en fazla 5 yıl kabul edilir.
//
// Ölçüm tanımları:
//   - Zamanında tamamlama : completed_at::date <= COALESCE(due_date, planned_date)
//   - MTTR (iş emri)      : ortalama (completed_at - started_at), saat
//   - MTBF                : aralıktaki arızalarda aynı varlığın ardışık arızaları
//                           arasındaki ortalama gün sayısı
//   - Uyum oranı          : zamanında tamamlanan / tamamlanan iş emri

const express = require('express');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { todayStr, addDays, daysBetween } = require('../../utils/schedule');

const router = express.Router();
router.use(requireAuth);
router.use(requirePermission('reports.view'));

const OPEN_SQL = `('Planlandı', 'Atandı', 'Devam Ediyor')`;
const MAX_RANGE_DAYS = 366 * 5;

function dateOnly(value) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function num(value) {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round(value, digits = 1) {
  const n = num(value);
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function parseRange(req) {
  const today = todayStr();
  const fromRaw = dateOnly(req.query.from);
  const toRaw = dateOnly(req.query.to);
  const to = toRaw || today;
  const from = fromRaw || addDays(to, -29);

  if (!from || !to) return { error: 'Tarih aralığı geçersiz.' };
  if (from > to) return { error: 'Başlangıç tarihi bitiş tarihinden sonra olamaz.' };
  if (daysBetween(from, to) > MAX_RANGE_DAYS) {
    return { error: 'Tarih aralığı en fazla 5 yıl olabilir.' };
  }
  return { from, to };
}

// GET /api/reports/summary — seçili aralığın özet göstergeleri
router.get('/summary', async (req, res) => {
  const range = parseRange(req);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to } = range;

  const [
    wo,
    woNow,
    faults,
    mtbf,
    maint,
    maintMaterial,
    faultMaterial,
    services,
    assets,
  ] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'Tamamlandı')::int AS completed,
         COUNT(*) FILTER (WHERE status = 'İptal')::int AS cancelled,
         COUNT(*) FILTER (WHERE status IN ${OPEN_SQL})::int AS open,
         COUNT(*) FILTER (WHERE status IN ${OPEN_SQL}
                            AND COALESCE(due_date, planned_date) < CURRENT_DATE)::int AS overdue,
         COUNT(*) FILTER (WHERE status = 'Tamamlandı'
                            AND completed_at::date <= COALESCE(due_date, planned_date))::int AS on_time,
         COUNT(*) FILTER (WHERE status = 'Tamamlandı'
                            AND completed_at::date > COALESCE(due_date, planned_date))::int AS late,
         COUNT(*) FILTER (WHERE postponed_count > 0)::int AS postponed,
         AVG(EXTRACT(EPOCH FROM (completed_at - started_at)) / 3600.0)::float8 AS avg_repair_hours
       FROM work_orders
       WHERE planned_date BETWEEN $1 AND $2`,
      [from, to]
    ),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ${OPEN_SQL})::int AS open_now,
         COUNT(*) FILTER (WHERE status IN ${OPEN_SQL}
                            AND COALESCE(due_date, planned_date) < CURRENT_DATE)::int AS overdue_now,
         COUNT(*) FILTER (WHERE status IN ${OPEN_SQL} AND assigned_to IS NULL)::int AS unassigned
       FROM work_orders`
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS opened,
         COUNT(*) FILTER (WHERE status = 'Tamamlandı')::int AS resolved,
         COUNT(*) FILTER (WHERE status <> 'Tamamlandı')::int AS open,
         COALESCE(SUM(external_service_cost), 0)::float8 AS cost,
         COUNT(*) FILTER (WHERE resolved_date IS NOT NULL
                            AND resolved_date < reported_date)::int AS invalid_dates,
         AVG(resolved_date - reported_date) FILTER (
           WHERE resolved_date IS NOT NULL AND resolved_date >= reported_date
         )::float8 AS avg_resolution_days
       FROM faults
       WHERE reported_date BETWEEN $1 AND $2`,
      [from, to]
    ),
    pool.query(
      `WITH gaps AS (
         SELECT reported_date - LAG(reported_date) OVER (
                  PARTITION BY asset_id ORDER BY reported_date
                ) AS gap
           FROM faults
          WHERE reported_date BETWEEN $1 AND $2
       )
       SELECT AVG(gap)::float8 AS mtbf_days FROM gaps WHERE gap IS NOT NULL`,
      [from, to]
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS count,
         COUNT(*) FILTER (WHERE type = 'Periyodik')::int AS periodic,
         COUNT(*) FILTER (WHERE type = 'Arıza Sonrası')::int AS corrective,
         COALESCE(SUM(extra_cost), 0)::float8 AS extra_cost
       FROM maintenance_records
       WHERE start_date BETWEEN $1 AND $2`,
      [from, to]
    ),
    pool.query(
      `SELECT COALESCE(SUM(mum.qty * mum.unit_cost), 0)::float8 AS cost
         FROM maintenance_used_materials mum
         JOIN maintenance_records mr ON mr.id = mum.record_id
        WHERE mr.start_date BETWEEN $1 AND $2`,
      [from, to]
    ),
    pool.query(
      `SELECT COALESCE(SUM(fum.qty * fum.unit_cost), 0)::float8 AS cost
         FROM fault_used_materials fum
         JOIN faults f ON f.id = fum.fault_id
        WHERE f.reported_date BETWEEN $1 AND $2`,
      [from, to]
    ),
    pool.query(
      `SELECT
         (SELECT COALESCE(SUM(service_cost), 0)::float8
            FROM inspection_records WHERE start_date BETWEEN $1 AND $2) AS inspection,
         (SELECT COALESCE(SUM(service_cost), 0)::float8
            FROM ext_maint_records WHERE start_date BETWEEN $1 AND $2) AS ext_maintenance,
         (SELECT COALESCE(SUM(service_cost), 0)::float8
            FROM calibration_records WHERE end_date BETWEEN $1 AND $2) AS calibration,
         (SELECT COALESCE(SUM(total_price), 0)::float8
            FROM purchases WHERE date BETWEEN $1 AND $2) AS purchases`,
      [from, to]
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE criticality = 'A')::int AS a,
         COUNT(*) FILTER (WHERE criticality = 'B')::int AS b,
         COUNT(*) FILTER (WHERE criticality = 'C')::int AS c,
         COUNT(*) FILTER (WHERE status = 'Arızalı')::int AS faulty,
         COUNT(*) FILTER (WHERE status = 'Pasif')::int AS passive
       FROM assets`
    ),
  ]);

  const w = wo.rows[0] || {};
  const wNow = woNow.rows[0] || {};
  const f = faults.rows[0] || {};
  const m = maint.rows[0] || {};
  const s = services.rows[0] || {};
  const a = assets.rows[0] || {};

  const completed = num(w.completed);
  const onTime = num(w.on_time);
  const maintenanceCost = num(m.extra_cost) + num(maintMaterial.rows[0]?.cost);
  const faultCost = num(f.cost) + num(faultMaterial.rows[0]?.cost);
  const totalCost = maintenanceCost + faultCost + num(s.inspection)
    + num(s.ext_maintenance) + num(s.calibration) + num(s.purchases);

  res.json({
    range: { from, to },
    workOrders: {
      total: num(w.total),
      completed,
      cancelled: num(w.cancelled),
      open: num(w.open),
      overdue: num(w.overdue),
      onTime,
      late: num(w.late),
      postponed: num(w.postponed),
      complianceRate: completed ? round((onTime / completed) * 100) : null,
      avgRepairHours: w.avg_repair_hours === null ? null : round(w.avg_repair_hours),
      openNow: num(wNow.open_now),
      overdueNow: num(wNow.overdue_now),
      unassigned: num(wNow.unassigned),
    },
    faults: {
      opened: num(f.opened),
      resolved: num(f.resolved),
      open: num(f.open),
      cost: round(faultCost, 2),
      avgResolutionDays: f.avg_resolution_days === null ? null : round(f.avg_resolution_days),
      invalidDates: num(f.invalid_dates),
      mtbfDays: mtbf.rows[0]?.mtbf_days === null || mtbf.rows[0]?.mtbf_days === undefined
        ? null
        : round(mtbf.rows[0].mtbf_days),
    },
    maintenance: {
      count: num(m.count),
      periodic: num(m.periodic),
      corrective: num(m.corrective),
      cost: round(maintenanceCost, 2),
    },
    assets: {
      total: num(a.total),
      byCriticality: { A: num(a.a), B: num(a.b), C: num(a.c) },
      faulty: num(a.faulty),
      passive: num(a.passive),
    },
    cost: {
      maintenance: round(maintenanceCost, 2),
      faults: round(faultCost, 2),
      inspections: round(s.inspection, 2),
      extMaintenance: round(s.ext_maintenance, 2),
      calibrations: round(s.calibration, 2),
      purchases: round(s.purchases, 2),
      total: round(totalCost, 2),
    },
  });
});

// GET /api/reports/trend?from=&to=&bucket=month|week — dönemsel seri
router.get('/trend', async (req, res) => {
  const range = parseRange(req);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to } = range;

  const bucket = req.query.bucket === 'week' ? 'week' : 'month';
  const step = bucket === 'week' ? '1 week' : '1 month';
  const label = bucket === 'week' ? 'IYYY-"W"IW' : 'YYYY-MM';

  const { rows } = await pool.query(
    `WITH buckets AS (
       SELECT generate_series(date_trunc('${bucket}', $1::date),
                              date_trunc('${bucket}', $2::date),
                              interval '${step}') AS b
     ),
     wo AS (
       SELECT date_trunc('${bucket}', planned_date) AS b, COUNT(*)::int AS n
         FROM work_orders WHERE planned_date BETWEEN $1 AND $2 GROUP BY 1
     ),
     wo_done AS (
       SELECT date_trunc('${bucket}', completed_at) AS b, COUNT(*)::int AS n
         FROM work_orders
        WHERE status = 'Tamamlandı'
          AND completed_at >= $1::date
          AND completed_at < ($2::date + interval '1 day')
        GROUP BY 1
     ),
     fault AS (
       SELECT date_trunc('${bucket}', reported_date) AS b, COUNT(*)::int AS n
         FROM faults WHERE reported_date BETWEEN $1 AND $2 GROUP BY 1
     ),
     maint AS (
       SELECT date_trunc('${bucket}', start_date) AS b, COUNT(*)::int AS n
         FROM maintenance_records WHERE start_date BETWEEN $1 AND $2 GROUP BY 1
     ),
     cost AS (
       SELECT date_trunc('${bucket}', start_date) AS b, SUM(extra_cost)::float8 AS v
         FROM maintenance_records WHERE start_date BETWEEN $1 AND $2 GROUP BY 1
       UNION ALL
       SELECT date_trunc('${bucket}', mr.start_date), SUM(mum.qty * mum.unit_cost)::float8
         FROM maintenance_used_materials mum
         JOIN maintenance_records mr ON mr.id = mum.record_id
        WHERE mr.start_date BETWEEN $1 AND $2 GROUP BY 1
       UNION ALL
       SELECT date_trunc('${bucket}', reported_date), SUM(external_service_cost)::float8
         FROM faults WHERE reported_date BETWEEN $1 AND $2 GROUP BY 1
       UNION ALL
       SELECT date_trunc('${bucket}', f.reported_date), SUM(fum.qty * fum.unit_cost)::float8
         FROM fault_used_materials fum
         JOIN faults f ON f.id = fum.fault_id
        WHERE f.reported_date BETWEEN $1 AND $2 GROUP BY 1
       UNION ALL
       SELECT date_trunc('${bucket}', start_date), SUM(service_cost)::float8
         FROM inspection_records WHERE start_date BETWEEN $1 AND $2 GROUP BY 1
       UNION ALL
       SELECT date_trunc('${bucket}', start_date), SUM(service_cost)::float8
         FROM ext_maint_records WHERE start_date BETWEEN $1 AND $2 GROUP BY 1
       UNION ALL
       SELECT date_trunc('${bucket}', end_date), SUM(service_cost)::float8
         FROM calibration_records WHERE end_date BETWEEN $1 AND $2 GROUP BY 1
       UNION ALL
       SELECT date_trunc('${bucket}', date), SUM(total_price)::float8
         FROM purchases WHERE date BETWEEN $1 AND $2 GROUP BY 1
     ),
     cost_by_bucket AS (SELECT b, SUM(v)::float8 AS v FROM cost GROUP BY b)
     SELECT to_char(bk.b, '${label}') AS period,
            to_char(bk.b, 'YYYY-MM-DD') AS period_start,
            COALESCE(wo.n, 0) AS work_orders,
            COALESCE(wd.n, 0) AS completed,
            COALESCE(fa.n, 0) AS faults,
            COALESCE(mt.n, 0) AS maintenance,
            ROUND(COALESCE(cb.v, 0)::numeric, 2)::float8 AS cost
       FROM buckets bk
       LEFT JOIN wo ON wo.b = bk.b
       LEFT JOIN wo_done wd ON wd.b = bk.b
       LEFT JOIN fault fa ON fa.b = bk.b
       LEFT JOIN maint mt ON mt.b = bk.b
       LEFT JOIN cost_by_bucket cb ON cb.b = bk.b
      ORDER BY bk.b`,
    [from, to]
  );

  res.json(rows.map((r) => ({
    period: r.period,
    periodStart: r.period_start,
    workOrders: num(r.work_orders),
    completed: num(r.completed),
    faults: num(r.faults),
    maintenance: num(r.maintenance),
    cost: round(r.cost, 2),
  })));
});

// GET /api/reports/assets?from=&to=&limit=10 — varlık kırılımı
router.get('/assets', async (req, res) => {
  const range = parseRange(req);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to } = range;

  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);

  const { rows } = await pool.query(
    `WITH fault_stats AS (
       SELECT asset_id,
              COUNT(*)::int AS faults,
              COUNT(*) FILTER (WHERE status = 'Tamamlandı')::int AS resolved,
              COALESCE(SUM(external_service_cost), 0)::float8 AS cost
         FROM faults WHERE reported_date BETWEEN $1 AND $2 GROUP BY asset_id
     ),
     fault_materials AS (
       SELECT f.asset_id, COALESCE(SUM(fum.qty * fum.unit_cost), 0)::float8 AS cost
         FROM fault_used_materials fum
         JOIN faults f ON f.id = fum.fault_id
        WHERE f.reported_date BETWEEN $1 AND $2
        GROUP BY f.asset_id
     ),
     maint_stats AS (
       SELECT asset_id,
              COUNT(*)::int AS maintenance,
              COALESCE(SUM(extra_cost), 0)::float8 AS cost
         FROM maintenance_records WHERE start_date BETWEEN $1 AND $2 GROUP BY asset_id
     ),
     maint_materials AS (
       SELECT mr.asset_id, COALESCE(SUM(mum.qty * mum.unit_cost), 0)::float8 AS cost
         FROM maintenance_used_materials mum
         JOIN maintenance_records mr ON mr.id = mum.record_id
        WHERE mr.start_date BETWEEN $1 AND $2
        GROUP BY mr.asset_id
     ),
     wo_stats AS (
       SELECT asset_id,
              COUNT(*)::int AS work_orders,
              COUNT(*) FILTER (WHERE status = 'Tamamlandı')::int AS completed
         FROM work_orders WHERE planned_date BETWEEN $1 AND $2 GROUP BY asset_id
     )
     SELECT a.id,
            a.name,
            a.asset_code,
            a.location,
            a.criticality,
            a.status,
            g.name AS group_name,
            COALESCE(f.faults, 0) AS faults,
            COALESCE(f.resolved, 0) AS resolved,
            COALESCE(m.maintenance, 0) AS maintenance,
            COALESCE(w.work_orders, 0) AS work_orders,
            COALESCE(w.completed, 0) AS completed,
            (COALESCE(f.cost, 0) + COALESCE(fm.cost, 0)
             + COALESCE(m.cost, 0) + COALESCE(mm.cost, 0))::float8 AS cost
       FROM assets a
       LEFT JOIN asset_groups g ON g.id = a.group_id
       LEFT JOIN fault_stats f ON f.asset_id = a.id
       LEFT JOIN fault_materials fm ON fm.asset_id = a.id
       LEFT JOIN maint_stats m ON m.asset_id = a.id
       LEFT JOIN maint_materials mm ON mm.asset_id = a.id
       LEFT JOIN wo_stats w ON w.asset_id = a.id
      WHERE COALESCE(f.faults, 0) + COALESCE(m.maintenance, 0) + COALESCE(w.work_orders, 0) > 0`,
    [from, to]
  );

  const items = rows.map((r) => ({
    assetId: r.id,
    assetName: r.name,
    assetCode: r.asset_code || '',
    location: r.location || '',
    groupName: r.group_name || '',
    criticality: r.criticality || 'B',
    status: r.status,
    faults: num(r.faults),
    resolved: num(r.resolved),
    maintenance: num(r.maintenance),
    workOrders: num(r.work_orders),
    completed: num(r.completed),
    cost: round(r.cost, 2),
  }));

  const topFaults = [...items]
    .sort((x, y) => y.faults - x.faults || y.cost - x.cost)
    .slice(0, limit);
  const topCost = [...items]
    .sort((x, y) => y.cost - x.cost)
    .slice(0, limit);

  res.json({ topFaults, topCost });
});

// GET /api/reports/technicians?from=&to= — teknisyen iş yükü
router.get('/technicians', async (req, res) => {
  const range = parseRange(req);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to } = range;

  const { rows } = await pool.query(
    `SELECT u.id,
            u.name,
            u.role,
            COUNT(wo.id)::int AS assigned,
            COUNT(*) FILTER (WHERE wo.status = 'Tamamlandı')::int AS completed,
            COUNT(*) FILTER (WHERE wo.status IN ${OPEN_SQL})::int AS open,
            COUNT(*) FILTER (WHERE wo.status IN ${OPEN_SQL}
                               AND COALESCE(wo.due_date, wo.planned_date) < CURRENT_DATE)::int AS overdue,
            AVG(EXTRACT(EPOCH FROM (wo.completed_at - wo.started_at)) / 3600.0)::float8 AS avg_repair_hours,
            COALESCE(SUM(wo.postponed_count), 0)::int AS postponements
       FROM work_orders wo
       JOIN users u ON u.id = wo.assigned_to
      WHERE wo.planned_date BETWEEN $1 AND $2
      GROUP BY u.id, u.name, u.role
      ORDER BY completed DESC, assigned DESC, u.name ASC`,
    [from, to]
  );

  res.json(rows.map((r) => {
    const assigned = num(r.assigned);
    const completed = num(r.completed);
    return {
      userId: r.id,
      name: r.name,
      role: r.role,
      assigned,
      completed,
      open: num(r.open),
      overdue: num(r.overdue),
      completionRate: assigned ? round((completed / assigned) * 100) : null,
      avgRepairHours: r.avg_repair_hours === null ? null : round(r.avg_repair_hours),
      postponements: num(r.postponements),
    };
  }));
});

// GET /api/reports/compliance?from=&to= — önleyici bakım uyum oranı
router.get('/compliance', async (req, res) => {
  const range = parseRange(req);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to } = range;

  const [overall, groups] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'Tamamlandı')::int AS completed,
         COUNT(*) FILTER (WHERE status = 'Tamamlandı'
                            AND completed_at::date <= COALESCE(due_date, planned_date))::int AS on_time,
         COUNT(*) FILTER (WHERE status IN ${OPEN_SQL}
                            AND COALESCE(due_date, planned_date) < CURRENT_DATE)::int AS overdue
       FROM work_orders
       WHERE planned_date BETWEEN $1 AND $2`,
      [from, to]
    ),
    pool.query(
      `SELECT g.id,
              g.name,
              COUNT(wo.id)::int AS total,
              COUNT(*) FILTER (WHERE wo.status = 'Tamamlandı')::int AS completed,
              COUNT(*) FILTER (WHERE wo.status = 'Tamamlandı'
                                 AND wo.completed_at::date <= COALESCE(wo.due_date, wo.planned_date))::int AS on_time,
              COUNT(*) FILTER (WHERE wo.status IN ${OPEN_SQL}
                                 AND COALESCE(wo.due_date, wo.planned_date) < CURRENT_DATE)::int AS overdue
         FROM asset_groups g
         JOIN assets a ON a.group_id = g.id
         JOIN work_orders wo ON wo.asset_id = a.id
        WHERE wo.planned_date BETWEEN $1 AND $2
        GROUP BY g.id, g.name
        ORDER BY total DESC, g.name ASC`,
      [from, to]
    ),
  ]);

  const o = overall.rows[0] || {};
  const shape = (r) => {
    const total = num(r.total);
    const completed = num(r.completed);
    const onTime = num(r.on_time);
    return {
      total,
      completed,
      onTime,
      overdue: num(r.overdue),
      complianceRate: completed ? round((onTime / completed) * 100) : null,
    };
  };

  res.json({
    overall: shape(o),
    groups: groups.rows.map((r) => ({ groupId: r.id, groupName: r.name, ...shape(r) })),
  });
});

module.exports = router;
