const express = require('express');
const { upload, safeUnlink } = require('../../middleware/upload');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { isUuid, safeUuid } = require('../../utils/formatters');
const { parsePagination, setPaginationHeaders } = require('../../utils/pagination');
const { logAudit, getClientIp } = require('../../utils/audit');

const router = express.Router();
router.use(requireAuth);

router.param('id', (req, res, next, id) => {
  if (!isUuid(id)) {
    return res.status(404).json({ error: 'Varlık bulunamadı.' });
  }
  next();
});


function fmtDate(d) {
  if (!d) return null;
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = new Date(d);
  return isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function toCamel(a) {
  return {
    id: a.id, name: a.name, assetCode: a.asset_code, serial: a.serial, brand: a.brand, model: a.model,
    capacity: a.capacity, description: a.description, groupId: a.group_id, parentId: a.parent_id,
    location: a.location, status: a.status,
    criticality: a.criticality || 'B',
    lastMaintenanceDate: fmtDate(a.last_maintenance_date),
    lastInspectionDate: fmtDate(a.last_inspection_date),
    lastExtMaintDate: fmtDate(a.last_ext_maint_date),
    lastCalibrationDate: fmtDate(a.last_calibration_date),
    createdDate: fmtDate(a.created_date),
  };
}

// GET /api/assets
router.get('/', async (req, res) => {
  const { limit, offset } = parsePagination(req.query, 10000, 10000);
  const { rows } = await pool.query(
    `SELECT a.*, COUNT(*) OVER() AS full_count,
            COALESCE(att.items, '[]'::json) AS attachments,
            COALESCE(sp.items, '[]'::json) AS spare_parts
     FROM assets a
     LEFT JOIN (
       SELECT asset_id, json_agg(json_build_object(
         'id', id, 'name', name, 'kind', kind, 'storageKey', storage_key, 'url', url, 'addedDate', added_date
       ) ORDER BY added_date DESC) AS items
       FROM asset_attachments
       GROUP BY asset_id
     ) att ON att.asset_id = a.id
     LEFT JOIN (
       SELECT asset_id, json_agg(material_id ORDER BY material_id) AS items
       FROM asset_spare_parts
       GROUP BY asset_id
     ) sp ON sp.asset_id = a.id
     ORDER BY a.name LIMIT $1 OFFSET $2`,
    [limit, offset]
  );
  const totalCount = rows.length > 0 ? parseInt(rows[0].full_count, 10) : 0;
  setPaginationHeaders(res, totalCount, limit, offset);
  res.json(rows.map(a => ({
    ...toCamel(a),
    attachments: a.attachments || [],
    spareParts: Array.isArray(a.spare_parts) ? a.spare_parts : []
  })));
});

// GET /api/assets/:id (ekler + yedek parçalarla birlikte)
router.get('/:id', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM assets WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Varlık bulunamadı.' });
  const { rows: attachments } = await pool.query('SELECT * FROM asset_attachments WHERE asset_id=$1 ORDER BY added_date DESC', [req.params.id]);
  const { rows: spareParts } = await pool.query('SELECT material_id FROM asset_spare_parts WHERE asset_id=$1', [req.params.id]);
  res.json({
    ...toCamel(rows[0]),
    attachments: attachments.map(a => ({ id: a.id, name: a.name, kind: a.kind, storageKey: a.storage_key, url: a.url, addedDate: a.added_date })),
    spareParts: spareParts.map(s => s.material_id),
  });
});

// POST /api/assets — Varlık Kodu benzersizliği veritabanı seviyesinde (UNIQUE) garanti edilir
router.post('/', requirePermission('assets.manage'), async (req, res) => {
  const b = req.body;
  try {
    const { rows } = await pool.query(
      `INSERT INTO assets (name, asset_code, serial, brand, model, capacity, description, group_id, parent_id, location, status, last_maintenance_date, criticality)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [b.name, b.assetCode || null, b.serial, b.brand, b.model, b.capacity, b.description,
       safeUuid(b.groupId), safeUuid(b.parentId), b.location, b.status || 'Aktif', b.lastMaintenanceDate || null,
       ['A', 'B', 'C'].includes(b.criticality) ? b.criticality : 'B']
    );

    await logAudit(pool, {
      userId: req.user.id,
      action: 'ASSET_CREATE',
      entity: 'assets',
      entityId: rows[0].id,
      details: { name: rows[0].name, assetCode: rows[0].asset_code },
      ipAddress: getClientIp(req),
    });

    res.status(201).json(toCamel(rows[0]));
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Bu varlık kodu zaten kullanılıyor.' });
    throw e;
  }
});

router.put('/:id', requirePermission('assets.manage'), async (req, res) => {
  const b = req.body;
  try {
    const { rows } = await pool.query(
      `UPDATE assets SET name=$1, asset_code=$2, serial=$3, brand=$4, model=$5, capacity=$6, description=$7,
         group_id=$8, parent_id=$9, location=$10, status=$11, last_maintenance_date=$12, criticality=$13
       WHERE id=$14 RETURNING *`,
      [b.name, b.assetCode || null, b.serial, b.brand, b.model, b.capacity, b.description,
       safeUuid(b.groupId), safeUuid(b.parentId), b.location, b.status, b.lastMaintenanceDate || null,
       ['A', 'B', 'C'].includes(b.criticality) ? b.criticality : 'B', req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Varlık bulunamadı.' });

    await logAudit(pool, {
      userId: req.user.id,
      action: 'ASSET_UPDATE',
      entity: 'assets',
      entityId: req.params.id,
      details: { name: rows[0].name, status: rows[0].status },
      ipAddress: getClientIp(req),
    });

    res.json(toCamel(rows[0]));
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Bu varlık kodu zaten kullanılıyor.' });
    throw e;
  }
});

router.delete('/:id', requirePermission('assets.delete'), async (req, res) => {
  const { rows } = await pool.query('DELETE FROM assets WHERE id=$1 RETURNING id, name', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Varlık bulunamadı.' });

  await logAudit(pool, {
    userId: req.user.id,
    action: 'ASSET_DELETE',
    entity: 'assets',
    entityId: req.params.id,
    details: { name: rows[0].name },
    ipAddress: getClientIp(req),
  });

  res.status(204).end();
});

// ---- Ekler ----
router.post('/:id/attachments', requirePermission('assets.attachments'), upload.single('file'), async (req, res) => {
  const { name, kind, url } = req.body;
  const isLink = kind === 'link';
  if (!isLink && !req.file) {
    return res.status(400).json({ error: 'Yüklenecek bir dosya seçilmedi veya geçersiz dosya biçimi.' });
  }
  const attName = (name && name.trim()) || (req.file ? req.file.originalname : 'Belge');
  const attKind = isLink ? 'link' : (kind || (req.file.mimetype.startsWith('image/') ? 'image' : 'dosya'));
  const storageKey = req.file ? req.file.filename : null;
  const linkUrl = isLink ? (url ? url.trim() : null) : null;
  const { rows } = await pool.query(
    'INSERT INTO asset_attachments (asset_id, name, kind, storage_key, url) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [req.params.id, attName, attKind, storageKey, linkUrl]
  );
  res.status(201).json({
    id: rows[0].id,
    name: rows[0].name,
    kind: rows[0].kind,
    storageKey: rows[0].storage_key,
    url: rows[0].url,
    addedDate: rows[0].added_date,
  });
});

router.delete('/:id/attachments/:attId', requirePermission('assets.attachments'), async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM asset_attachments WHERE (id::text=$1 OR storage_key=$1) AND asset_id=$2', [req.params.attId, req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Ek bulunamadı.' });
  if (rows[0].storage_key) {
    safeUnlink(rows[0].storage_key);
  }
  await pool.query('DELETE FROM asset_attachments WHERE id=$1', [rows[0].id]);
  res.status(204).end();
});

// ---- Yedek Parçalar ----
const saveSparePartsHandler = async (req, res) => {
  const { materialIds } = req.body;
  const validMaterialIds = Array.isArray(materialIds) ? materialIds.filter(isUuid) : [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM asset_spare_parts WHERE asset_id=$1', [req.params.id]);
    if (validMaterialIds.length > 0) {
      await client.query(
        `INSERT INTO asset_spare_parts (asset_id, material_id)
         SELECT $1, unnest($2::uuid[])
         ON CONFLICT DO NOTHING`,
        [req.params.id, validMaterialIds]
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};
router.put('/:id/spare-parts', requirePermission('assets.manage'), saveSparePartsHandler);
router.post('/:id/spare-parts', requirePermission('assets.manage'), saveSparePartsHandler);


router.get('/:id/spare-parts', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT m.id, m.name, m.unit, m.qty, m.min_qty, m.unit_cost FROM materials m
     JOIN asset_spare_parts asp ON asp.material_id = m.id
     WHERE asp.asset_id = $1 ORDER BY m.name`,
    [req.params.id]
  );
  res.json(rows.map(toCamel));
});

// ---- Varlık Geçmişi: bakım + arıza + muayene + dış bakım (tek ekranda) ----
router.get('/:id/history', async (req, res) => {
  const id = req.params.id;
  const [maint, faults, insp, ext] = await Promise.all([
    pool.query(`SELECT tracking_no, end_date AS date, type FROM maintenance_records WHERE asset_id=$1`, [id]),
    pool.query(`SELECT tracking_no, COALESCE(resolved_date, reported_date) AS date, title, status FROM faults WHERE asset_id=$1`, [id]),
    pool.query(`SELECT ir.tracking_no, ir.end_date AS date, ir.contractor FROM inspection_records ir
                JOIN inspection_record_assets ira ON ira.record_id=ir.id WHERE ira.asset_id=$1`, [id]),
    pool.query(`SELECT er.tracking_no, er.end_date AS date, er.contractor FROM ext_maint_records er
                JOIN ext_maint_record_assets era ON era.record_id=er.id WHERE era.asset_id=$1`, [id]),
  ]);
  const combined = [
    ...maint.rows.map(r => ({ kind: 'Bakım', date: r.date, label: `${r.type} bakım tamamlandı`, trackingNo: r.tracking_no })),
    ...faults.rows.map(r => ({ kind: 'Arıza', date: r.date, label: r.title, open: r.status !== 'Tamamlandı', trackingNo: r.tracking_no })),
    ...insp.rows.map(r => ({ kind: 'Muayene', date: r.date, label: `Muayene${r.contractor ? ' — ' + r.contractor : ''}`, trackingNo: r.tracking_no })),
    ...ext.rows.map(r => ({ kind: 'Dış Bakım', date: r.date, label: `Dış Bakım${r.contractor ? ' — ' + r.contractor : ''}`, trackingNo: r.tracking_no })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  res.json(combined);
});

module.exports = router;
