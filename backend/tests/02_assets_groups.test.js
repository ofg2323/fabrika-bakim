const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const { api, getAdminToken } = require('./helpers');

describe('Modül 3 & 4: Varlık Grupları ve Varlıklar Testleri', () => {
  let adminToken;
  let createdGroupId;
  let createdAssetId;
  const uniqueCode = `V-${Date.now().toString().slice(-6)}`;

  before(async () => {
    const auth = await getAdminToken();
    adminToken = auth.token;
  });

  test('Varlık grubu oluşturulabilmeli (POST /api/asset-groups)', async () => {
    const groupName = `Enjeksiyon Presleri ${Date.now()}`;
    const res = await api('/api/asset-groups', {
      method: 'POST',
      body: {
        name: groupName,
        periodDays: 45,
        inspectionEnabled: true,
        inspectionPeriodDays: 180,
        inspectionBaselineDate: '2026-10-15',
        extMaintEnabled: true,
        extMaintPeriodDays: 365,
        extMaintBaselineDate: '2026-11-20',
        checklist: [
          { id: 'q1', text: 'Hidrolik yağ seviyesini kontrol et' },
          { id: 'q2', text: 'Basınç valflerini test et' }
        ],
      },
    }, adminToken);

    assert.strictEqual(res.status, 201);
    assert.ok(res.data.id);
    assert.strictEqual(res.data.name, groupName);
    assert.strictEqual(res.data.periodDays, 45);
    assert.strictEqual(res.data.inspectionEnabled, true);
    assert.strictEqual(res.data.inspectionBaselineDate, '2026-10-15');
    assert.strictEqual(res.data.extMaintEnabled, true);
    assert.strictEqual(res.data.extMaintBaselineDate, '2026-11-20');
    assert.strictEqual(res.data.checklist.length, 2);
    createdGroupId = res.data.id;
  });

  test('Varlık grupları listelenebilmeli (GET /api/asset-groups)', async () => {
    const res = await api('/api/asset-groups', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data));
    const found = res.data.find(g => g.id === createdGroupId);
    assert.ok(found);
    assert.strictEqual(found.periodDays, 45);
    assert.strictEqual(found.weekendWork, false);
    assert.strictEqual(found.inspectionBaselineDate, '2026-10-15');
    assert.strictEqual(found.extMaintBaselineDate, '2026-11-20');
  });

  test('Varlık grubu güncellenebilmeli ve kontrol listesine yeni maddeler eklenebilmeli (PUT /api/asset-groups/:id)', async () => {
    assert.ok(createdGroupId);
    const updatedName = `Enjeksiyon Presleri Güncel ${Date.now()}`;
    const res = await api(`/api/asset-groups/${createdGroupId}`, {
      method: 'PUT',
      body: {
        name: updatedName,
        periodDays: 60,
        weekendWork: true,
        inspectionEnabled: true,
        inspectionPeriodDays: 180,
        inspectionBaselineDate: '2026-10-15',
        extMaintEnabled: true,
        extMaintPeriodDays: 365,
        extMaintBaselineDate: '2026-11-20',
        checklist: [
          { id: 'q1', text: 'Hidrolik yağ seviyesini kontrol et' },
          { id: 'q2', text: 'Basınç valflerini test et' },
          { id: 'q3', text: 'Emniyet kapısı siviçlerini kontrol et' }
        ],
      },
    }, adminToken);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.name, updatedName);
    assert.strictEqual(res.data.periodDays, 60);
    assert.strictEqual(res.data.weekendWork, true);
    assert.strictEqual(res.data.checklist.length, 3);
    assert.strictEqual(res.data.checklist[2].text, 'Emniyet kapısı siviçlerini kontrol et');

    const listRes = await api('/api/asset-groups', {}, adminToken);
    const found = listRes.data.find(g => g.id === createdGroupId);
    assert.ok(found);
    assert.strictEqual(found.weekendWork, true);
    assert.strictEqual(found.checklist.length, 3);
  });

  test('Bakım periyodu 0 olarak kaydedilebilir (planlama kapalı)', async () => {
    const res = await api('/api/asset-groups', {
      method: 'POST',
      body: { name: `Periyotsuz Grup ${Date.now()}`, periodDays: 0 },
    }, adminToken);
    assert.strictEqual(res.status, 201);
    assert.strictEqual(res.data.periodDays, 0, '0 değeri 30 güne dönüştürülmemeli');

    const putRes = await api(`/api/asset-groups/${res.data.id}`, {
      method: 'PUT',
      body: { name: res.data.name, periodDays: 0 },
    }, adminToken);
    assert.strictEqual(putRes.status, 200);
    assert.strictEqual(putRes.data.periodDays, 0);

    const delRes = await api(`/api/asset-groups/${res.data.id}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(delRes.status, 204);
  });

  test('Varlık grubuna bağlı yeni bir varlık oluşturulabilmeli (POST /api/assets)', async () => {
    assert.ok(createdGroupId);
    const res = await api('/api/assets', {
      method: 'POST',
      body: {
        name: 'Büyük Enjeksiyon Presi 01',
        assetCode: uniqueCode,
        groupId: createdGroupId,
        location: 'A Blok Hat 2',
        status: 'Aktif',
        serialNo: 'SN-998877',
        brand: 'Engel',
        model: 'Victory 330',
        capacity: '330 Ton',
        description: 'Ana gövde plastik basım presi',
      },
    }, adminToken);

    assert.strictEqual(res.status, 201);
    assert.ok(res.data.id);
    assert.strictEqual(res.data.name, 'Büyük Enjeksiyon Presi 01');
    assert.strictEqual(res.data.assetCode, uniqueCode);
    assert.strictEqual(res.data.status, 'Aktif');
    createdAssetId = res.data.id;
  });

  test('Aynı varlık koduyla ikinci varlık oluşturulması engellenmeli', async () => {
    assert.ok(createdGroupId);
    const res = await api('/api/assets', {
      method: 'POST',
      body: {
        name: 'Mükerrer Pres',
        assetCode: uniqueCode, // Aynı kod
        groupId: createdGroupId,
      },
    }, adminToken);

    assert.strictEqual(res.status, 400);
    assert.ok(res.data.error);
  });

  let testMaterialId;

  test('Varlık için yedek parça malzemesi oluşturulup bağlanabilmeli (PUT /api/assets/:id/spare-parts)', async () => {
    assert.ok(createdAssetId);

    // 1. Bir test malzemesi oluştur
    const matRes = await api('/api/materials', {
      method: 'POST',
      body: {
        name: `O-Ring Conta ${Date.now()}`,
        unit: 'adet',
        qty: 25,
        minQty: 5,
        unitCost: 120.5,
      },
    }, adminToken);
    assert.strictEqual(matRes.status, 201);
    testMaterialId = matRes.data.id;

    // 2. Varlığa yedek parça olarak bağla
    const res = await api(`/api/assets/${createdAssetId}/spare-parts`, {
      method: 'PUT',
      body: {
        materialIds: [testMaterialId],
      },
    }, adminToken);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.ok, true);
  });

  test('Varlığa bağlı yedek parçalar listelenebilmeli (GET /api/assets/:id/spare-parts)', async () => {
    assert.ok(createdAssetId);
    const res = await api(`/api/assets/${createdAssetId}/spare-parts`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data));
    assert.strictEqual(res.data.length, 1);
    assert.strictEqual(res.data[0].id, testMaterialId);
  });

  test('Aynı yedek parça birden fazla varlığa tanımlanabilmeli ve varlık listesinde dönmeli', async () => {
    assert.ok(createdGroupId && testMaterialId);
    const secondRes = await api('/api/assets', {
      method: 'POST',
      body: {
        name: 'İkinci Yedek Parça Varlığı',
        assetCode: `${uniqueCode}-B`,
        groupId: createdGroupId,
      },
    }, adminToken);
    assert.strictEqual(secondRes.status, 201);
    const secondId = secondRes.data.id;
    try {
      const saveRes = await api(`/api/assets/${secondId}/spare-parts`, {
        method: 'PUT',
        body: { materialIds: [testMaterialId] },
      }, adminToken);
      assert.strictEqual(saveRes.status, 200);

      const firstSpare = await api(`/api/assets/${createdAssetId}/spare-parts`, {}, adminToken);
      const secondSpare = await api(`/api/assets/${secondId}/spare-parts`, {}, adminToken);
      assert.deepStrictEqual(firstSpare.data.map(m => m.id), [testMaterialId]);
      assert.deepStrictEqual(secondSpare.data.map(m => m.id), [testMaterialId]);

      const listRes = await api('/api/assets', {}, adminToken);
      assert.strictEqual(listRes.status, 200);
      const firstRow = listRes.data.find(a => a.id === createdAssetId);
      const secondRow = listRes.data.find(a => a.id === secondId);
      assert.ok(firstRow && Array.isArray(firstRow.spareParts));
      assert.ok(firstRow.spareParts.includes(testMaterialId));
      assert.ok(secondRow && Array.isArray(secondRow.spareParts));
      assert.ok(secondRow.spareParts.includes(testMaterialId));
    } finally {
      await api(`/api/assets/${secondId}`, { method: 'DELETE' }, adminToken);
    }
  });

  test('İçinde varlık bulunan grup silinmeye çalışıldığında 400 dönmeli', async () => {
    assert.ok(createdGroupId);
    const res = await api(`/api/asset-groups/${createdGroupId}`, {
      method: 'DELETE',
    }, adminToken);

    assert.strictEqual(res.status, 400);
    assert.ok(res.data.error);
  });

  test('Varlık başarıyla silinebilmeli (DELETE /api/assets/:id)', async () => {
    assert.ok(createdAssetId);
    const res = await api(`/api/assets/${createdAssetId}`, {
      method: 'DELETE',
    }, adminToken);

    assert.strictEqual(res.status, 204);

    const getRes = await api(`/api/assets/${createdAssetId}`, {}, adminToken);
    assert.strictEqual(getRes.status, 404);
  });

  test('Varlık silindikten sonra boş kalan grup silinebilmeli (DELETE /api/asset-groups/:id)', async () => {
    assert.ok(createdGroupId);
    const res = await api(`/api/asset-groups/${createdGroupId}`, {
      method: 'DELETE',
    }, adminToken);

    assert.strictEqual(res.status, 204);

    const checkRes = await api(`/api/asset-groups/${createdGroupId}`, {}, adminToken);
    assert.strictEqual(checkRes.status, 404);
  });
});
