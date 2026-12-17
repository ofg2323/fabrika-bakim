const express = require('express');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { auditMutations } = require('../../middleware/audit-mutations');
const { isUuid, fmtDate } = require('../../utils/formatters');

const router = express.Router();
router.use(requireAuth);
router.use(auditMutations('asset_group'));

router.param('id', (req, res, next, id) => {
  if (!isUuid(id)) {
    return res.status(404).json({ error: 'Grup bulunamadı.' });
  }
  next();
});


// Bakım periyodu: 0 "planlama kapalı" anlamına gelir; boş/geçersiz değerde varsayılan 30 gün kullanılır.
function parsePeriodDays(value, fallback = 30) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

function toCamel(g) {
  return {
    id: g.id,
    name: g.name,
    periodDays: g.period_days,
    weekendWork: !!g.weekend_work,
    checklist: g.checklist,
    inspectionEnabled: g.inspection_enabled,
    inspectionPeriodDays: g.inspection_period_days,
    inspectionBaselineDate: fmtDate(g.inspection_baseline_date),
    extMaintEnabled: g.ext_maint_enabled,
    extMaintPeriodDays: g.ext_maint_period_days,
    extMaintBaselineDate: fmtDate(g.ext_maint_baseline_date),
    calibrationEnabled: g.calibration_enabled,
    calibrationPeriodDays: g.calibration_period_days,
    calibrationBaselineDate: fmtDate(g.calibration_baseline_date),
  };
}

router.get('/', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM asset_groups ORDER BY name');
  res.json(rows.map(toCamel));
});

router.post('/', requirePermission('asset_groups.manage'), async (req, res) => {
  const b = req.body;
  if (!b.name || !String(b.name).trim()) {
    return res.status(400).json({ error: 'Grup adı zorunludur.' });
  }
  const inspDate = b.inspectionEnabled ? fmtDate(b.inspectionBaselineDate) : null;
  const extDate = b.extMaintEnabled ? fmtDate(b.extMaintBaselineDate) : null;
  const calibDate = b.calibrationEnabled ? fmtDate(b.calibrationBaselineDate) : null;
  const periodDays = parsePeriodDays(b.periodDays);
  const weekendWork = !!b.weekendWork;

  const { rows } = await pool.query(
    `INSERT INTO asset_groups (
       name, period_days, weekend_work, checklist, 
       inspection_enabled, inspection_period_days, inspection_baseline_date, 
       ext_maint_enabled, ext_maint_period_days, ext_maint_baseline_date,
       calibration_enabled, calibration_period_days, calibration_baseline_date
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [
      b.name.trim(), periodDays, weekendWork, JSON.stringify(b.checklist || []),
      !!b.inspectionEnabled, b.inspectionEnabled ? (parseInt(b.inspectionPeriodDays, 10) || null) : null, inspDate,
      !!b.extMaintEnabled, b.extMaintEnabled ? (parseInt(b.extMaintPeriodDays, 10) || null) : null, extDate,
      !!b.calibrationEnabled, b.calibrationEnabled ? (parseInt(b.calibrationPeriodDays, 10) || null) : null, calibDate
    ]
  );
  res.status(201).json(toCamel(rows[0]));
});

router.put('/:id', requirePermission('asset_groups.manage'), async (req, res) => {
  const b = req.body;
  if (!b.name || !String(b.name).trim()) {
    return res.status(400).json({ error: 'Grup adı zorunludur.' });
  }
  const inspDate = b.inspectionEnabled ? fmtDate(b.inspectionBaselineDate) : null;
  const extDate = b.extMaintEnabled ? fmtDate(b.extMaintBaselineDate) : null;
  const calibDate = b.calibrationEnabled ? fmtDate(b.calibrationBaselineDate) : null;
  const periodDays = parsePeriodDays(b.periodDays);
  const weekendWork = !!b.weekendWork;

  const { rows } = await pool.query(
    `UPDATE asset_groups SET 
       name=$1, period_days=$2, weekend_work=$3, checklist=$4, 
       inspection_enabled=$5, inspection_period_days=$6, inspection_baseline_date=$7, 
       ext_maint_enabled=$8, ext_maint_period_days=$9, ext_maint_baseline_date=$10,
       calibration_enabled=$11, calibration_period_days=$12, calibration_baseline_date=$13
     WHERE id=$14 RETURNING *`,
    [
      b.name.trim(), periodDays, weekendWork, JSON.stringify(b.checklist || []),
      !!b.inspectionEnabled, b.inspectionEnabled ? (parseInt(b.inspectionPeriodDays, 10) || null) : null, inspDate,
      !!b.extMaintEnabled, b.extMaintEnabled ? (parseInt(b.extMaintPeriodDays, 10) || null) : null, extDate,
      !!b.calibrationEnabled, b.calibrationEnabled ? (parseInt(b.calibrationPeriodDays, 10) || null) : null, calibDate,
      req.params.id
    ]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Grup bulunamadı.' });
  res.json(toCamel(rows[0]));
});

router.delete('/:id', requirePermission('asset_groups.delete'), async (req, res) => {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS c FROM assets WHERE group_id=$1', [req.params.id]);
  if (rows[0].c > 0) return res.status(400).json({ error: 'Bu gruba bağlı varlıklar var, önce onları taşıyın veya silin.' });
  await pool.query('DELETE FROM asset_groups WHERE id=$1', [req.params.id]);
  res.status(204).end();
});

module.exports = router;
