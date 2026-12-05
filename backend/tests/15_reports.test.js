const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, getAdminToken, pool } = require('./helpers');

function dayOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

const today = dayOffset(0);

describe('Modül 22: Raporlama & Analitik (P2)', () => {
  let adminToken;
  let techToken;
  let depoToken;
  let techUserId;
  let depoUserId;
  let groupId;
  let assetId;
  let faultId;
  let onTimeWoId;
  let lateWoId;

  const stamp = Date.now();

  before(async () => {
    const auth = await getAdminToken();
    adminToken = auth.token;

    const groupRes = await api('/api/asset-groups', {
      method: 'POST',
      body: { name: `Rapor Test Grubu ${stamp}`, periodDays: 30 },
    }, adminToken);
    assert.strictEqual(groupRes.status, 201);
    groupId = groupRes.data.id;

    const assetRes = await api('/api/assets', {
      method: 'POST',
      body: { name: `Rapor Test Makinesi ${stamp}`, groupId, status: 'Aktif', criticality: 'A' },
    }, adminToken);
    assert.strictEqual(assetRes.status, 201);
    assetId = assetRes.data.id;

    const techRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Rapor Test Teknisyen_${stamp}`, role: 'Teknisyen', password: 'tech-password-123' },
    }, adminToken);
    assert.strictEqual(techRes.status, 201);
    techUserId = techRes.data.id;

    const techLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: techUserId, password: 'tech-password-123' },
    });
    assert.strictEqual(techLogin.status, 200);
    techToken = techLogin.data.token;

    const depoRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Rapor Test Depo_${stamp}`, role: 'Depo Sorumlusu', password: 'depo-password-123' },
    }, adminToken);
    assert.strictEqual(depoRes.status, 201);
    depoUserId = depoRes.data.id;

    const depoLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: depoUserId, password: 'depo-password-123' },
    });
    assert.strictEqual(depoLogin.status, 200);
    depoToken = depoLogin.data.token;

    // Zamanında tamamlanan iş emri: vade yarın
    const onTime = await api('/api/work-orders', {
      method: 'POST',
      body: { assetId, type: 'Periyodik', plannedDate: today, dueDate: dayOffset(1) },
    }, adminToken);
    assert.strictEqual(onTime.status, 201);
    onTimeWoId = onTime.data.id;

    // Geciken iş emri: vade dün
    const late = await api('/api/work-orders', {
      method: 'POST',
      body: { assetId, type: 'Genel/Diğer', plannedDate: today, dueDate: dayOffset(-1) },
    }, adminToken);
    assert.strictEqual(late.status, 201);
    lateWoId = late.data.id;

    for (const woId of [onTimeWoId, lateWoId]) {
      await api(`/api/work-orders/${woId}/assign`, {
        method: 'PATCH',
        body: { assignedTo: techUserId },
      }, adminToken);
      await api(`/api/work-orders/${woId}/status`, {
        method: 'PATCH',
        body: { status: 'Devam Ediyor' },
      }, adminToken);
      const done = await api(`/api/work-orders/${woId}/status`, {
        method: 'PATCH',
        body: { status: 'Tamamlandı' },
      }, adminToken);
      assert.strictEqual(done.status, 200);
    }

    // Arıza kaydı (rapor maliyet ve MTBF hesabı için)
    const { rows } = await pool.query(
      `INSERT INTO faults (tracking_no, asset_id, title, reported_date, priority, status, resolved_date, external_service_cost)
       VALUES ($1, $2, $3, CURRENT_DATE, 'Orta', 'Tamamlandı', CURRENT_DATE, 1500)
       RETURNING id`,
      [`RT-${stamp}`, assetId, `Rapor test arızası ${stamp}`]
    );
    faultId = rows[0].id;
  });

  after(async () => {
    if (faultId) await pool.query('DELETE FROM faults WHERE id = $1', [faultId]);
    if (assetId) await api(`/api/assets/${assetId}`, { method: 'DELETE' }, adminToken);
    if (groupId) await api(`/api/asset-groups/${groupId}`, { method: 'DELETE' }, adminToken);
    if (techUserId) await api(`/api/users/${techUserId}`, { method: 'DELETE' }, adminToken);
    if (depoUserId) await api(`/api/users/${depoUserId}`, { method: 'DELETE' }, adminToken);
  });

  test('Oturum olmadan rapor uçları 401 döner', async () => {
    const res = await api('/api/reports/summary', {}, false);
    assert.strictEqual(res.status, 401);
  });

  test('Depo sorumlusu raporlara erişemez (403)', async () => {
    const res = await api('/api/reports/summary', {}, depoToken);
    assert.strictEqual(res.status, 403);
  });

  test('Teknisyen raporları okuyabilir', async () => {
    const res = await api(`/api/reports/summary?from=${today}&to=${today}`, {}, techToken);
    assert.strictEqual(res.status, 200);
  });

  test('Özet: iş emri, arıza, bakım, varlık ve maliyet bölümleri döner', async () => {
    const res = await api(`/api/reports/summary?from=${today}&to=${today}`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    const d = res.data;

    assert.deepStrictEqual(d.range, { from: today, to: today });
    for (const key of ['total', 'completed', 'cancelled', 'open', 'overdue', 'onTime', 'late',
      'postponed', 'openNow', 'overdueNow', 'unassigned']) {
      assert.strictEqual(typeof d.workOrders[key], 'number', `workOrders.${key} sayı olmalı`);
    }
    assert.ok(d.workOrders.completed >= 2, 'en az 2 tamamlanan iş emri beklenir');
    assert.ok(d.workOrders.onTime >= 1, 'en az 1 zamanında tamamlanan beklenir');
    assert.ok(d.workOrders.late >= 1, 'en az 1 geciken tamamlanan beklenir');

    assert.strictEqual(typeof d.faults.opened, 'number');
    assert.ok(d.faults.cost >= 1500, 'arıza maliyeti en az 1500 olmalı');
    assert.strictEqual(typeof d.maintenance.count, 'number');
    assert.strictEqual(typeof d.assets.byCriticality.A, 'number');
    assert.ok(d.assets.total >= 1);

    const sum = d.cost.maintenance + d.cost.faults + d.cost.inspections
      + d.cost.extMaintenance + d.cost.calibrations + d.cost.purchases;
    assert.ok(Math.abs(sum - d.cost.total) < 0.02, 'kategori toplamı genel toplama eşit olmalı');
  });

  test('Geçersiz tarih aralığı 400 döner', async () => {
    const res = await api('/api/reports/summary?from=2026-12-31&to=2026-01-01', {}, adminToken);
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /Başlangıç/);
  });

  test('Tarih parametresi verilmezse son 30 gün kullanılır', async () => {
    const res = await api('/api/reports/summary', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.range.to, today);
    assert.ok(res.data.range.from < res.data.range.to);
  });

  test('Trend aylık kırılımda artan dönemler döner', async () => {
    const res = await api(`/api/reports/trend?from=${today}&to=${today}`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data));
    assert.ok(res.data.length >= 1);
    const row = res.data[0];
    assert.match(row.period, /^\d{4}-\d{2}$/);
    for (const key of ['workOrders', 'completed', 'faults', 'maintenance', 'cost']) {
      assert.strictEqual(typeof row[key], 'number', `trend.${key} sayı olmalı`);
    }
    assert.ok(row.completed >= 2, 'bu ay en az 2 tamamlanan iş emri olmalı');
  });

  test('Trend haftalık kırılımda hafta etiketi döner', async () => {
    const res = await api(`/api/reports/trend?from=${today}&to=${today}&bucket=week`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.length >= 1);
    assert.match(res.data[0].period, /^\d{4}-W\d{2}$/);
  });

  test('Varlık raporu arıza ve maliyet sıralamalarını döner', async () => {
    const res = await api(`/api/reports/assets?from=${today}&to=${today}&limit=50`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data.topFaults));
    assert.ok(Array.isArray(res.data.topCost));

    const mine = res.data.topFaults.find((a) => a.assetId === assetId);
    assert.ok(mine, 'test varlığı arıza listesinde olmalı');
    assert.ok(mine.faults >= 1);
    assert.ok(mine.cost >= 1500, 'varlık maliyeti arıza maliyetini içermeli');
    assert.strictEqual(mine.criticality, 'A');
  });

  test('Varlık raporu aralık dışında test varlığını getirmez', async () => {
    const res = await api('/api/reports/assets?from=2020-01-01&to=2020-01-31&limit=100', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(!res.data.topFaults.some((a) => a.assetId === assetId));
    assert.ok(!res.data.topCost.some((a) => a.assetId === assetId));
  });

  test('Limit parametresi üst sınıra çekilir', async () => {
    const res = await api(`/api/reports/assets?from=${today}&to=${today}&limit=1`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.topFaults.length <= 1);
    assert.ok(res.data.topCost.length <= 1);
  });

  test('Teknisyen raporu atama ve tamamlama sayılarını döner', async () => {
    const res = await api(`/api/reports/technicians?from=${today}&to=${today}`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    const mine = res.data.find((t) => t.userId === techUserId);
    assert.ok(mine, 'test teknisyeni raporda olmalı');
    assert.ok(mine.assigned >= 2);
    assert.ok(mine.completed >= 2);
    assert.strictEqual(mine.overdue, 0, 'tamamlanan işler geciken sayılmamalı');
  });

  test('Uyum raporu genel ve grup kırılımını döner', async () => {
    const res = await api(`/api/reports/compliance?from=${today}&to=${today}`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.overall.total >= 2);
    assert.ok(res.data.overall.complianceRate >= 0 && res.data.overall.complianceRate <= 100);

    const g = res.data.groups.find((x) => x.groupId === groupId);
    assert.ok(g, 'test grubu uyum raporunda olmalı');
    assert.ok(g.total >= 2);
  });

  test('Maliyet raporu bakım kaydı maliyetini yansıtır', async () => {
    const { rows } = await pool.query(
      `INSERT INTO maintenance_records (asset_id, type, start_date, end_date, extra_cost, notes)
       VALUES ($1, 'Periyodik', CURRENT_DATE, CURRENT_DATE, 250, $2)
       RETURNING id`,
      [assetId, `Rapor test bakımı ${stamp}`]
    );
    const recordId = rows[0].id;
    try {
      const res = await api(`/api/reports/summary?from=${today}&to=${today}`, {}, adminToken);
      assert.strictEqual(res.status, 200);
      assert.ok(res.data.cost.maintenance >= 250, 'bakım maliyeti en az 250 olmalı');
      assert.ok(res.data.maintenance.count >= 1);
    } finally {
      await pool.query('DELETE FROM maintenance_records WHERE id = $1', [recordId]);
    }
  });
});
