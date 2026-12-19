const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, getAdminToken, pool } = require('./helpers');
const syncService = require('../src/modules/sync/sync.service');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Modül 24: Yönetici Kullanıcı Hareketi Bildirimleri', () => {
  let adminToken;
  let adminId;
  let techToken;
  let techUserId;
  let assetId;
  let faultId;
  let maintenanceId;
  let faultActivityId;
  let maintenanceActivityId;
  const stamp = Date.now();

  async function waitForActivity(predicate, timeoutMs = 5000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const res = await api('/api/activity-notifications?all=true', {}, adminToken);
      if (res.status === 200 && Array.isArray(res.data)) {
        const found = res.data.find(predicate);
        if (found) return found;
      }
      await sleep(120);
    }
    return null;
  }

  before(async () => {
    const auth = await getAdminToken();
    adminToken = auth.token;
    adminId = auth.admin.id;

    const assetRes = await api('/api/assets', {
      method: 'POST',
      body: { name: `Hareket Bildirimi Varlığı ${stamp}`, status: 'Aktif' },
    }, adminToken);
    assert.strictEqual(assetRes.status, 201);
    assetId = assetRes.data.id;

    const techRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Hareket Bildirimi Teknisyen ${stamp}`, role: 'Teknisyen', password: 'tech-password-123' },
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
    if (techUserId) {
      await pool.query('DELETE FROM activity_notifications WHERE actor_id = $1', [techUserId]);
    }
    if (maintenanceId) {
      await pool.query('DELETE FROM maintenance_records WHERE id = $1', [maintenanceId]);
    }
    if (faultId) {
      await pool.query('DELETE FROM faults WHERE id = $1', [faultId]);
    }
    if (assetId) {
      await pool.query('DELETE FROM assets WHERE id = $1', [assetId]);
    }
    if (techUserId) {
      await pool.query('DELETE FROM users WHERE id = $1', [techUserId]);
    }
  });

  test('1. Teknisyen arıza oluşturunca onay akışı kullanılır, ayrıca hareket bildirimi üretilmez', async () => {
    const createRes = await api('/api/faults', {
      method: 'POST',
      body: { assetId, title: `Hareket Test Arızası ${stamp}`, priority: 'Yüksek' },
    }, techToken);
    assert.strictEqual(createRes.status, 201);
    faultId = createRes.data.id;
    assert.strictEqual(createRes.data.status, 'Açık');

    await sleep(300);
    const listRes = await api('/api/activity-notifications?all=true', {}, adminToken);
    assert.strictEqual(listRes.status, 200);
    const duplicateCreate = listRes.data.find((n) => n.actorId === techUserId && n.entityId === faultId);
    assert.strictEqual(duplicateCreate, undefined, 'Arıza oluşturma mevcut onay bildirimiyle iletilmeli.');

    const approvals = await api('/api/fault-notifications?all=true', {}, adminToken);
    assert.strictEqual(approvals.status, 200);
    assert.ok(approvals.data.some((n) => n.faultId === faultId && n.status === 'Beklemede'));
  });

  test('2. Teknisyen arızayı kapatınca yöneticiye hareket bildirimi düşer ve SSE yayınlanır', async () => {
    assert.ok(faultId);
    const messages = [];
    const fakeClient = { write: (msg) => messages.push(msg) };
    syncService.clients.add(fakeClient);
    try {
      const closeRes = await api(`/api/faults/${faultId}`, {
        method: 'PUT',
        body: {
          status: 'Tamamlandı',
          techSolution: 'Arıza test kapsamında onarıldı.',
          resolvedDate: '2026-12-19',
        },
      }, techToken);
      assert.strictEqual(closeRes.status, 200);
      assert.strictEqual(closeRes.data.status, 'Tamamlandı');

      const activity = await waitForActivity((n) => n.actorId === techUserId && n.entityId === faultId && n.kind === 'fault_closed');
      assert.ok(activity, 'Arıza kapatma hareketi bildirim listesine düşmeli.');
      assert.strictEqual(activity.actorName, `Hareket Bildirimi Teknisyen ${stamp}`);
      assert.strictEqual(activity.actorRole, 'Teknisyen');
      assert.strictEqual(activity.module, 'faults');
      assert.strictEqual(activity.title, 'Arıza kapatıldı');
      assert.match(activity.message, /arıza kaydını kapattı/);
      assert.strictEqual(activity.readAt, null);
      faultActivityId = activity.id;

      const started = Date.now();
      while (Date.now() - started < 2000) {
        const activityMessages = messages.filter((m) => m.startsWith('event: notification\n') && m.includes('"action":"activity"'));
        if (activityMessages.some((m) => m.includes(faultId))) break;
        await sleep(80);
      }
      const activityMessages = messages.filter((m) => m.startsWith('event: notification\n') && m.includes('"action":"activity"'));
      assert.ok(activityMessages.length > 0, 'Aktivite bildirimi named SSE notification olayı olarak yayınlanmalı.');
      assert.ok(activityMessages.some((m) => m.includes(faultId)), 'SSE yükü arıza hareketini içermeli.');
    } finally {
      syncService.clients.delete(fakeClient);
    }
  });

  test('3. Teknisyen bakım tamamlayınca yöneticiye hareket bildirimi düşer', async () => {
    assert.ok(assetId);
    const maintRes = await api('/api/maintenance', {
      method: 'POST',
      body: {
        assetId,
        type: 'Periyodik',
        startDate: '2026-12-19',
        endDate: '2026-12-19',
        notes: 'Hareket test bakımı',
      },
    }, techToken);
    assert.strictEqual(maintRes.status, 201);
    maintenanceId = maintRes.data.id;

    const activity = await waitForActivity((n) => n.actorId === techUserId && n.entityId === maintenanceId && n.kind === 'maintenance_completed');
    assert.ok(activity, 'Bakım tamamlandı hareketi bildirim listesine düşmeli.');
    assert.strictEqual(activity.module, 'maint');
    assert.strictEqual(activity.moduleLabel, 'Bakımlar');
    assert.strictEqual(activity.title, 'Bakım tamamlandı');
    assert.match(activity.message, /bakım kaydını tamamladı/);
    assert.match(activity.message, new RegExp(maintRes.data.trackingNo));
    assert.strictEqual(activity.readAt, null);
    maintenanceActivityId = activity.id;
  });

  test('4. Yöneticinin kendi değişikliği hareket bildirimi oluşturmaz', async () => {
    assert.ok(maintenanceId);
    const updateRes = await api(`/api/maintenance/${maintenanceId}`, {
      method: 'PUT',
      body: { notes: 'Yönetici notu güncellendi.' },
    }, adminToken);
    assert.strictEqual(updateRes.status, 200);

    await sleep(350);
    const listRes = await api('/api/activity-notifications?all=true', {}, adminToken);
    assert.strictEqual(listRes.status, 200);
    const managerRows = listRes.data.filter((n) => n.entityId === maintenanceId && n.actorId === adminId);
    assert.strictEqual(managerRows.length, 0, 'Yönetici işlemleri hareket bildirimi üretmemeli.');
  });

  test('5. Hareket bildirimleri yetki, okundu işaretleme ve filtreleme kurallarına uyar', async () => {
    assert.ok(faultActivityId && maintenanceActivityId);

    assert.strictEqual((await api('/api/activity-notifications', {}, techToken)).status, 403);
    assert.strictEqual((await api(`/api/activity-notifications/${faultActivityId}/read`, { method: 'PATCH' }, techToken)).status, 403);
    assert.strictEqual((await api('/api/activity-notifications/read-all', { method: 'POST' }, techToken)).status, 403);

    const singleRead = await api(`/api/activity-notifications/${faultActivityId}/read`, { method: 'PATCH' }, adminToken);
    assert.strictEqual(singleRead.status, 200);
    assert.ok(singleRead.data.readAt, 'Tek hareket okundu işaretlenmeli.');
    assert.strictEqual(singleRead.data.id, faultActivityId);

    let listRes = await api('/api/activity-notifications?all=true', {}, adminToken);
    assert.strictEqual(listRes.status, 200);
    let rows = listRes.data;
    assert.ok(rows.find((n) => n.id === faultActivityId).readAt);
    assert.strictEqual(rows.find((n) => n.id === maintenanceActivityId).readAt, null);

    const missing = await api('/api/activity-notifications/00000000-0000-4000-8000-000000000000/read', { method: 'PATCH' }, adminToken);
    assert.strictEqual(missing.status, 404);
    const invalid = await api('/api/activity-notifications/gecersiz-id/read', { method: 'PATCH' }, adminToken);
    assert.strictEqual(invalid.status, 404);

    const readAll = await api('/api/activity-notifications/read-all', { method: 'POST' }, adminToken);
    assert.strictEqual(readAll.status, 200);
    assert.ok(readAll.data.updated >= 1);

    listRes = await api('/api/activity-notifications?all=true&module=maint&q=bak%C4%B1m', {}, adminToken);
    assert.strictEqual(listRes.status, 200);
    rows = listRes.data;
    assert.ok(rows.length > 0);
    assert.ok(rows.every((n) => n.module === 'maint'));

    const allAfter = await api('/api/activity-notifications?all=true', {}, adminToken);
    assert.strictEqual(allAfter.status, 200);
    assert.ok(allAfter.data.find((n) => n.id === maintenanceActivityId).readAt, 'Tümü okundu işaretlenmeli.');
  });
});
