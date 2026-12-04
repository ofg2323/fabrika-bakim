// Otomatik iş emri üretimi.
// Hem günlük zamanlanmış görev hem de "Şimdi Üret" butonu bu servisi kullanır.
'use strict';

const pool = require('../../db/pool');
const { getNextTrackingNo } = require('../../utils/counters');
const { computeNextDueDate, addDays, todayStr, daysBetween } = require('../../utils/schedule');

const OPEN_STATUSES = ['Planlandı', 'Atandı', 'Devam Ediyor'];

function priorityFor(criticality, dueDate, today) {
  const overdueDays = dueDate ? daysBetween(dueDate, today) : 0;
  let priority = criticality === 'A' ? 'Yüksek' : (criticality === 'C' ? 'Düşük' : 'Orta');
  if (overdueDays > 7 || (overdueDays > 0 && criticality === 'A')) priority = 'Kritik';
  return priority;
}

/**
 * Vadesi yaklaşan/geçmiş varlıklar için periyodik iş emri üretir.
 * Aynı varlık + tipte açık iş emri varsa atlanır (mükerrer üretim yapılmaz).
 *
 * @param {{ horizonDays?: number, userId?: string|null, userName?: string }} opts
 */
async function generateDueWorkOrders({ horizonDays = 7, userId = null, userName = 'Sistem' } = {}) {
  const horizon = Math.min(365, Math.max(0, parseInt(horizonDays, 10) || 0));
  const today = todayStr();
  const limitDate = addDays(today, horizon);

  const { rows: assets } = await pool.query(`
    SELECT a.id, a.name, a.criticality, a.last_maintenance_date, a.created_date,
           g.period_days, g.weekend_work, g.checklist
      FROM assets a
      JOIN asset_groups g ON g.id = a.group_id
     WHERE a.status <> 'Pasif'
       AND g.period_days IS NOT NULL
       AND g.period_days > 0
  `);

  const { rows: openRows } = await pool.query(
    `SELECT asset_id FROM work_orders
      WHERE type = 'Periyodik' AND status = ANY($1::text[])`,
    [OPEN_STATUSES]
  );
  const alreadyOpen = new Set(openRows.map((r) => r.asset_id));

  const candidates = [];
  for (const asset of assets) {
    const due = computeNextDueDate(asset, { period_days: asset.period_days, weekend_work: asset.weekend_work });
    if (!due || due > limitDate) continue;
    if (alreadyOpen.has(asset.id)) continue;

    candidates.push({
      asset,
      due,
      priority: priorityFor(asset.criticality, due, today),
      checklist: Array.isArray(asset.checklist) ? asset.checklist : [],
    });
  }

  if (candidates.length === 0) {
    return { created: 0, skipped: 0, horizonDays: horizon, items: [] };
  }

  const client = await pool.connect();
  const items = [];
  let skipped = 0;
  try {
    await client.query('BEGIN');

    for (const item of candidates) {
      const trackingNo = await getNextTrackingNo('wo', client);
      const { rows } = await client.query(
        `INSERT INTO work_orders (
           tracking_no, asset_id, type, status, priority, source,
           planned_date, due_date, checklist, created_by, notes
         ) VALUES ($1, $2, 'Periyodik', 'Planlandı', $3, 'Otomatik', $4, $5, $6, $7, $8)
         ON CONFLICT (asset_id, type) WHERE status IN ('Planlandı', 'Atandı', 'Devam Ediyor')
         DO NOTHING
         RETURNING id, tracking_no`,
        [
          trackingNo,
          item.asset.id,
          item.priority,
          item.due,
          item.due,
          JSON.stringify(item.checklist),
          userId,
          `Otomatik oluşturuldu (vade: ${item.due}).`,
        ]
      );

      if (!rows[0]) {
        skipped += 1;
        continue;
      }

      await client.query(
        `INSERT INTO work_order_events (work_order_id, user_id, user_name, action, to_status, note)
         VALUES ($1, $2, $3, 'create', 'Planlandı', $4)`,
        [rows[0].id, userId, userName, `Otomatik üretim — vade ${item.due}`]
      );

      items.push({
        id: rows[0].id,
        trackingNo: rows[0].tracking_no,
        assetId: item.asset.id,
        assetName: item.asset.name,
        priority: item.priority,
        plannedDate: item.due,
        dueDate: item.due,
      });
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return { created: items.length, skipped, horizonDays: horizon, items };
}

module.exports = { generateDueWorkOrders, priorityFor, OPEN_STATUSES };
