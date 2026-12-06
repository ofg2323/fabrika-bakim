const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, getAdminToken, pool } = require('./helpers');

function dayOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

describe('Modül 21: İş Emri Yaşam Döngüsü (P1)', () => {
  let adminToken;
  let techToken;
  let techUserId;
  let groupId;
  let assetId;
  let asset2Id;
  let woId;
  let overdueWoId;
  let maintenanceId;

  const stamp = Date.now();

  before(async () => {
    const auth = await getAdminToken();
    adminToken = auth.token;

    const groupRes = await api('/api/asset-groups', {
      method: 'POST',
      body: { name: `İş Emri Test Grubu ${stamp}`, periodDays: 30 },
    }, adminToken);
    assert.strictEqual(groupRes.status, 201);
    groupId = groupRes.data.id;

    const assetRes = await api('/api/assets', {
      method: 'POST',
      body: {
        name: `İş Emri Test Makinesi ${stamp}`,
        groupId,
        status: 'Aktif',
        criticality: 'A',
      },
    }, adminToken);
    assert.strictEqual(assetRes.status, 201);
    assetId = assetRes.data.id;

    const asset2Res = await api('/api/assets', {
      method: 'POST',
      body: {
        name: `İş Emri Test Makinesi 2 ${stamp}`,
        groupId,
        status: 'Aktif',
        criticality: 'X',
      },
    }, adminToken);
    assert.strictEqual(asset2Res.status, 201);
    asset2Id = asset2Res.data.id;

    const techRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Test Teknisyen İşEmri_${stamp}`, role: 'Teknisyen', password: 'tech-password-123' },
    }, adminToken);
    assert.strictEqual(techRes.status, 201);
    techUserId = techRes.data.id;

    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: techUserId, password: 'tech-password-123' },
    });
    assert.strictEqual(loginRes.status, 200);
    techToken = loginRes.data.token;
  });

  after(async () => {
    // Bağlı bakım kaydı silinince iş emri yeniden açılır; sonra iş emirleri silinir.
    if (maintenanceId) {
      await api(`/api/maintenance/${maintenanceId}`, { method: 'DELETE' }, adminToken);
    }
    if (woId) await api(`/api/work-orders/${woId}`, { method: 'DELETE' }, adminToken);
    if (overdueWoId) await api(`/api/work-orders/${overdueWoId}`, { method: 'DELETE' }, adminToken);
    if (assetId) await api(`/api/assets/${assetId}`, { method: 'DELETE' }, adminToken);
    if (asset2Id) await api(`/api/assets/${asset2Id}`, { method: 'DELETE' }, adminToken);
    if (groupId) await api(`/api/asset-groups/${groupId}`, { method: 'DELETE' }, adminToken);
    if (techUserId) await api(`/api/users/${techUserId}`, { method: 'DELETE' }, adminToken);
  });

  test('Varlık kritikliği kaydedilir, geçersiz değer B olarak saklanır', async () => {
    const a1 = await api(`/api/assets/${assetId}`, {}, adminToken);
    assert.strictEqual(a1.status, 200);
    assert.strictEqual(a1.data.criticality, 'A');

    const a2 = await api(`/api/assets/${asset2Id}`, {}, adminToken);
    assert.strictEqual(a2.data.criticality, 'B');
  });

  test('İş emri oluşturulur: W takip no, kritiklik A için otomatik Yüksek öncelik', async () => {
    const res = await api('/api/work-orders', {
      method: 'POST',
      body: {
        assetId,
        type: 'Periyodik',
        plannedDate: dayOffset(2),
        dueDate: dayOffset(4),
        notes: 'Test iş emri',
      },
    }, adminToken);

    assert.strictEqual(res.status, 201);
    assert.ok(res.data.id);
    assert.match(res.data.trackingNo, /^W\d{5}$/, 'W + 5 haneli takip no olmalı');
    assert.strictEqual(res.data.status, 'Planlandı');
    assert.strictEqual(res.data.priority, 'Yüksek');
    assert.strictEqual(res.data.source, 'Manuel');
    assert.strictEqual(res.data.isOpen, true);
    assert.strictEqual(res.data.criticality, 'A');
    woId = res.data.id;
  });

  test('Aynı varlık + tip için ikinci açık iş emri reddedilir (409)', async () => {
    const res = await api('/api/work-orders', {
      method: 'POST',
      body: { assetId, type: 'Periyodik', plannedDate: dayOffset(3) },
    }, adminToken);
    assert.strictEqual(res.status, 409);
  });

  test('Geçersiz durum geçişi 400 döner (Planlandı → Tamamlandı)', async () => {
    const res = await api(`/api/work-orders/${woId}/status`, {
      method: 'PATCH',
      body: { status: 'Tamamlandı' },
    }, adminToken);
    assert.strictEqual(res.status, 400);
  });

  test('Atama yapılınca durum Atandı olur ve teknisyen "Benim işlerim" listesinde görür', async () => {
    const assignRes = await api(`/api/work-orders/${woId}/assign`, {
      method: 'PATCH',
      body: { assignedTo: techUserId },
    }, adminToken);
    assert.strictEqual(assignRes.status, 200);
    assert.strictEqual(assignRes.data.status, 'Atandı');
    assert.strictEqual(assignRes.data.assignedTo, techUserId);

    const mineRes = await api('/api/work-orders?assignedTo=me', {}, techToken);
    assert.strictEqual(mineRes.status, 200);
    assert.ok(mineRes.data.some(w => w.id === woId), 'Teknisyen kendi işini görmeli');

    const statsRes = await api('/api/work-orders/stats', {}, techToken);
    assert.strictEqual(statsRes.status, 200);
    assert.ok(statsRes.data.mine >= 1);
    assert.ok(statsRes.data.open >= 1);
  });

  test('İş başlatılır: durum Devam Ediyor, startedAt dolar', async () => {
    const res = await api(`/api/work-orders/${woId}/status`, {
      method: 'PATCH',
      body: { status: 'Devam Ediyor' },
    }, techToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.status, 'Devam Ediyor');
    assert.ok(res.data.startedAt, 'startedAt dolu olmalı');
  });

  test('Erteleme planlanan tarihi değiştirir ve sayacı artırır', async () => {
    const newDate = dayOffset(6);
    const res = await api(`/api/work-orders/${woId}/postpone`, {
      method: 'POST',
      body: { newDate, reason: 'Yedek parça bekleniyor' },
    }, techToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(String(res.data.plannedDate).slice(0, 10), newDate);
    assert.strictEqual(res.data.postponedCount, 1);
    assert.ok(res.data.lastPostponedAt);
  });

  test('Geciken iş emri filtresi vadesi geçmiş açık işleri getirir', async () => {
    const createRes = await api('/api/work-orders', {
      method: 'POST',
      body: {
        assetId: asset2Id,
        type: 'Genel/Diğer',
        plannedDate: dayOffset(-5),
        dueDate: dayOffset(-3),
      },
    }, adminToken);
    assert.strictEqual(createRes.status, 201);
    overdueWoId = createRes.data.id;
    assert.strictEqual(createRes.data.isOverdue, true);
    assert.ok(createRes.data.daysOverdue >= 3);

    const res = await api('/api/work-orders?status=overdue', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.some(w => w.id === overdueWoId), 'Geciken iş emri listede olmalı');
  });

  test('Bakım formu ile tamamlama iş emrini kapatır ve kaydı bağlar', async () => {
    const res = await api('/api/maintenance', {
      method: 'POST',
      body: {
        assetId,
        workOrderId: woId,
        type: 'Periyodik',
        startDate: dayOffset(0),
        endDate: dayOffset(0),
        notes: 'İş emri üzerinden tamamlandı',
        checklistResults: [
          { questionId: 'q1', text: 'Yağ seviyesi kontrol edildi', result: 'Uygun' },
          { questionId: 'q2', text: 'Kayış gerginliği', result: 'Uygun' },
        ],
        usedMaterials: [],
      },
    }, adminToken);

    assert.strictEqual(res.status, 201);
    assert.ok(res.data.trackingNo.startsWith('B'));
    maintenanceId = res.data.id;

    const woRes = await api(`/api/work-orders/${woId}`, {}, adminToken);
    assert.strictEqual(woRes.status, 200);
    assert.strictEqual(woRes.data.status, 'Tamamlandı');
    assert.ok(woRes.data.completedAt, 'completedAt dolu olmalı');
    assert.strictEqual(woRes.data.maintenanceRecordId, maintenanceId);
    assert.strictEqual(woRes.data.maintenanceTrackingNo, res.data.trackingNo);
    assert.strictEqual(woRes.data.isOpen, false);
    assert.ok(Array.isArray(woRes.data.events) && woRes.data.events.length >= 4,
      'Durum geçmişi oluşturma, atama, başlatma ve tamamlamayı içermeli');
    assert.ok(woRes.data.events.some(e => e.action === 'complete'));
  });

  test('Tamamlanmış iş emri tekrar açılabilir (Tamamlandı → Devam Ediyor)', async () => {
    const res = await api(`/api/work-orders/${woId}/status`, {
      method: 'PATCH',
      body: { status: 'Devam Ediyor', note: 'Kontrol eksik kaldı' },
    }, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.status, 'Devam Ediyor');
    assert.strictEqual(res.data.completedAt, null);
  });

  test('Teknisyen iş emri silemez (403), yönetici silebilir (204)', async () => {
    const forbidden = await api(`/api/work-orders/${overdueWoId}`, { method: 'DELETE' }, techToken);
    assert.strictEqual(forbidden.status, 403);

    const ok = await api(`/api/work-orders/${overdueWoId}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(ok.status, 204);
    overdueWoId = null;
  });

  test('Otomatik üretim mükerrer kayıt açmaz', async () => {
    const res = await api('/api/work-orders/generate', {
      method: 'POST',
      body: { horizonDays: 30 },
    }, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(typeof res.data.created === 'number');

    // Aynı varlık + tip için açık iş emri zaten var; ikinci üretim yeni kayıt açmamalı.
    const again = await api('/api/work-orders/generate', {
      method: 'POST',
      body: { horizonDays: 30 },
    }, adminToken);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.data.created, 0, 'İkinci üretimde yeni kayıt oluşmamalı');

    // Test varlıkları için oluşan otomatik iş emirlerini temizle.
    const { rows } = await pool.query(
      `DELETE FROM work_orders
        WHERE asset_id = ANY($1::uuid[])
          AND id <> $2
        RETURNING id`,
      [[assetId, asset2Id], woId]
    );
    assert.ok(rows.length >= 0);
  });

  test('Bakım periyodu 0 olan grupta otomatik iş emri üretilmez', async () => {
    const groupRes = await api('/api/asset-groups', {
      method: 'POST',
      body: { name: `Periyotsuz İş Emri Grubu ${stamp}`, periodDays: 0 },
    }, adminToken);
    assert.strictEqual(groupRes.status, 201);
    assert.strictEqual(groupRes.data.periodDays, 0, 'Periyot 0 olarak saklanmalı');

    const zeroAssetRes = await api('/api/assets', {
      method: 'POST',
      body: {
        name: `Periyotsuz Test Makinesi ${stamp}`,
        groupId: groupRes.data.id,
        status: 'Aktif',
        criticality: 'A',
      },
    }, adminToken);
    assert.strictEqual(zeroAssetRes.status, 201);

    const genRes = await api('/api/work-orders/generate', {
      method: 'POST',
      body: { horizonDays: 30 },
    }, adminToken);
    assert.strictEqual(genRes.status, 200);

    const { rows } = await pool.query(
      'SELECT COUNT(*)::int AS c FROM work_orders WHERE asset_id = $1',
      [zeroAssetRes.data.id]
    );
    assert.strictEqual(rows[0].c, 0, 'Bakım periyodu 0 olan varlık için iş emri oluşmamalı');

    // Bu üretim turunda diğer test varlıkları için oluşan kayıtları temizle.
    await pool.query(
      `DELETE FROM work_orders
        WHERE asset_id = ANY($1::uuid[])
          AND id <> $2`,
      [[assetId, asset2Id, zeroAssetRes.data.id], woId]
    );
    await api(`/api/assets/${zeroAssetRes.data.id}`, { method: 'DELETE' }, adminToken);
    await api(`/api/asset-groups/${groupRes.data.id}`, { method: 'DELETE' }, adminToken);
  });

  test('Geçersiz kimlik 404 döner', async () => {
    const res = await api('/api/work-orders/00000000-0000-0000-0000-000000000000', {}, adminToken);
    assert.strictEqual(res.status, 404);

    const bad = await api('/api/work-orders/abc', {}, adminToken);
    assert.strictEqual(bad.status, 404);
  });
});
