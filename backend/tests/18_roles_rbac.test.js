const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, getAdminToken, pool } = require('./helpers');

describe('Modül 18: Rol Yönetimi ve Yetki Tabanlı Erişim (RBAC)', () => {
  const stamp = Date.now();
  let adminToken;
  let adminUser;
  let systemRoles = {};

  let roleId = null;
  let roleName = `Özel Rapor Rolü ${stamp}`;
  let roleUserId = null;
  let roleUserToken = null;

  let tempAdminRoleId = null;
  let tempAdminUserId = null;

  before(async () => {
    const auth = await getAdminToken();
    adminToken = auth.token;
    adminUser = auth.admin;

    const rolesRes = await api('/api/roles', {}, adminToken);
    assert.strictEqual(rolesRes.status, 200);
    assert.ok(Array.isArray(rolesRes.data));
    systemRoles = Object.fromEntries(rolesRes.data.map((r) => [r.name, r]));
    for (const name of ['Yönetici', 'Teknisyen', 'Depo Sorumlusu']) {
      assert.ok(systemRoles[name], `Varsayılan rol eksik: ${name}`);
      assert.strictEqual(systemRoles[name].isSystem, true);
    }
  });

  after(async () => {
    // Test yarıda kalsa bile sistem rolünü ve geçici kayıtları güvenle geri al.
    if (systemRoles.Yönetici) {
      await pool.query(
        "UPDATE roles SET permissions = $1::jsonb WHERE name = 'Yönetici'",
        [JSON.stringify(systemRoles.Yönetici.permissions)]
      ).catch(() => {});
    }
    for (const id of [roleUserId, tempAdminUserId]) {
      if (id) await pool.query('DELETE FROM users WHERE id = $1', [id]).catch(() => {});
    }
    for (const id of [roleId, tempAdminRoleId]) {
      if (id) await pool.query('DELETE FROM roles WHERE id = $1 AND is_system = false', [id]).catch(() => {});
    }
  });

  test('Yetki ve modül kataloğu (/api/roles/meta) döner', async () => {
    const res = await api('/api/roles/meta', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data.modules));
    assert.ok(Array.isArray(res.data.permissions));
    const moduleKeys = res.data.modules.map((m) => m.key);
    const permKeys = res.data.permissions.map((p) => p.key);
    for (const key of ['panel', 'assets', 'workorders', 'faults', 'stock', 'reports', 'settings']) {
      assert.ok(moduleKeys.includes(key), `Modül kataloğunda eksik: ${key}`);
    }
    for (const key of ['roles.manage', 'users.manage', 'reports.view', 'faults.manage', 'assets.delete']) {
      assert.ok(permKeys.includes(key), `Yetki kataloğunda eksik: ${key}`);
    }
  });

  test('Varsayılan roller yetki ve modül listeleriyle listelenir', async () => {
    const adminRole = systemRoles.Yönetici;
    assert.ok(adminRole.permissions.includes('roles.manage'));
    assert.ok(adminRole.modules.includes('notifications'));
    assert.ok(Number(adminRole.userCount) >= 1);

    const techRole = systemRoles.Teknisyen;
    assert.ok(techRole.permissions.includes('work_orders.manage'));
    assert.ok(!techRole.permissions.includes('notifications.manage'));
    assert.ok(!techRole.modules.includes('notifications'));

    const depoRole = systemRoles['Depo Sorumlusu'];
    assert.ok(depoRole.permissions.includes('stock.manage'));
    assert.ok(!depoRole.permissions.includes('reports.view'));
  });

  test('Geçersiz izin/modül ile rol oluşturulamaz; geçerli özel rol oluşturulur', async () => {
    const emptyName = await api('/api/roles', {
      method: 'POST',
      body: { name: '   ', permissions: [], modules: [] },
    }, adminToken);
    assert.strictEqual(emptyName.status, 400);

    const badPerm = await api('/api/roles', {
      method: 'POST',
      body: { name: `Hatalı Yetki ${stamp}`, permissions: ['super.power'], modules: [] },
    }, adminToken);
    assert.strictEqual(badPerm.status, 400);
    assert.match(badPerm.data.error, /Geçersiz/i);

    const badModule = await api('/api/roles', {
      method: 'POST',
      body: { name: `Hatalı Modül ${stamp}`, permissions: [], modules: ['unknown-module'] },
    }, adminToken);
    assert.strictEqual(badModule.status, 400);
    assert.match(badModule.data.error, /Geçersiz/i);

    const nonArray = await api('/api/roles', {
      method: 'POST',
      body: { name: `Hatalı Dizi ${stamp}`, permissions: 'reports.view', modules: [] },
    }, adminToken);
    assert.strictEqual(nonArray.status, 400);

    const created = await api('/api/roles', {
      method: 'POST',
      body: {
        name: roleName,
        description: 'Yalnızca rapor görüntüleme test rolü',
        permissions: ['reports.view'],
        modules: ['panel', 'reports'],
      },
    }, adminToken);
    assert.strictEqual(created.status, 201);
    assert.strictEqual(created.data.name, roleName);
    assert.strictEqual(created.data.isSystem, false);
    assert.deepStrictEqual(created.data.permissions, ['reports.view']);
    assert.deepStrictEqual(created.data.modules, ['panel', 'reports']);
    roleId = created.data.id;

    const duplicate = await api('/api/roles', {
      method: 'POST',
      body: { name: roleName.toLocaleLowerCase('tr-TR'), permissions: [], modules: [] },
    }, adminToken);
    assert.strictEqual(duplicate.status, 400);
  });

  test('Sistem rolleri yeniden adlandırılamaz ve silinemez', async () => {
    const techRole = systemRoles.Teknisyen;

    const rename = await api(`/api/roles/${techRole.id}`, {
      method: 'PUT',
      body: { name: `Yeni Teknisyen ${stamp}` },
    }, adminToken);
    assert.strictEqual(rename.status, 400);
    assert.match(rename.data.error, /Sistem rolü/i);

    const del = await api(`/api/roles/${techRole.id}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(del.status, 400);
    assert.match(del.data.error, /Sistem rol/i);

    const invalidPerm = await api(`/api/roles/${techRole.id}`, {
      method: 'PUT',
      body: { permissions: ['gecersiz.yetki'] },
    }, adminToken);
    assert.strictEqual(invalidPerm.status, 400);
    assert.match(invalidPerm.data.error, /Geçersiz/i);
  });

  test('Atanmış özel rol silinemez; kullanıcı özel rolle oluşturulabilir', async () => {
    const userRes = await api('/api/users', {
      method: 'POST',
      body: {
        name: `Rol Test Kullanıcısı ${stamp}`,
        role: roleName,
        password: 'RoleTest123',
      },
    }, adminToken);
    assert.strictEqual(userRes.status, 201);
    assert.strictEqual(userRes.data.role, roleName);
    roleUserId = userRes.data.id;

    const rolesRes = await api('/api/roles', {}, adminToken);
    assert.strictEqual(rolesRes.status, 200);
    const row = rolesRes.data.find((r) => r.id === roleId);
    assert.ok(row);
    assert.strictEqual(Number(row.userCount), 1);

    const del = await api(`/api/roles/${roleId}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(del.status, 400);
    assert.match(del.data.error, /atanmış/i);

    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: roleUserId, password: 'RoleTest123' },
    });
    assert.strictEqual(loginRes.status, 200);
    roleUserToken = loginRes.data.token;
  });

  test('Yetki kaldırılınca aynı oturumda 403, eklenince yeniden giriş olmadan 200 döner', async () => {
    const reportOk = await api('/api/reports/summary', {}, roleUserToken);
    assert.strictEqual(reportOk.status, 200);

    const auditDenied = await api('/api/audit-logs', {}, roleUserToken);
    assert.strictEqual(auditDenied.status, 403);

    const update = await api(`/api/roles/${roleId}`, {
      method: 'PUT',
      body: { permissions: ['audit.view'], modules: ['panel', 'settings'] },
    }, adminToken);
    assert.strictEqual(update.status, 200, JSON.stringify(update.data));
    assert.deepStrictEqual(update.data.permissions, ['audit.view']);
    assert.deepStrictEqual(update.data.modules, ['panel', 'settings']);

    const reportDenied = await api('/api/reports/summary', {}, roleUserToken);
    assert.strictEqual(reportDenied.status, 403);

    const auditOk = await api('/api/audit-logs?limit=5', {}, roleUserToken);
    assert.strictEqual(auditOk.status, 200);
    assert.ok(Array.isArray(auditOk.data.logs));

    const list = await api('/api/roles', {}, roleUserToken);
    assert.strictEqual(list.status, 200);
    const current = list.data.find((r) => r.id === roleId);
    assert.ok(current);
    assert.deepStrictEqual(current.permissions, ['audit.view']);
    assert.deepStrictEqual(current.modules, ['panel', 'settings']);

    const badUpdate = await api(`/api/roles/${roleId}`, {
      method: 'PUT',
      body: { permissions: ['olmayan.yetki'] },
    }, adminToken);
    assert.strictEqual(badUpdate.status, 400);
  });

  test('Özel rol yeniden adlandırılınca kullanıcıların rolü de güncellenir', async () => {
    const nextName = `Rol Denetim Uzmanı ${stamp}`;
    const update = await api(`/api/roles/${roleId}`, {
      method: 'PUT',
      body: { name: nextName },
    }, adminToken);
    assert.strictEqual(update.status, 200);
    assert.strictEqual(update.data.name, nextName);
    roleName = nextName;

    const usersRes = await api('/api/users', {}, adminToken);
    assert.strictEqual(usersRes.status, 200);
    const row = usersRes.data.find((u) => u.id === roleUserId);
    assert.ok(row);
    assert.strictEqual(row.role, nextName);

    // İzinler korunur; mevcut token yeni rol adıyla çalışmaya devam eder.
    const auditOk = await api('/api/audit-logs?limit=1', {}, roleUserToken);
    assert.strictEqual(auditOk.status, 200);
  });

  test('Rol işlemleri denetim izine yazılır', async () => {
    const res = await api('/api/audit-logs?entityType=role&limit=200', {}, adminToken);
    assert.strictEqual(res.status, 200);
    const logs = res.data.logs.filter((l) => l.entityId === roleId);
    assert.ok(logs.some((l) => l.action === 'CREATE' && l.entityType === 'role'));
    assert.ok(logs.some((l) => l.action === 'UPDATE' && l.entityType === 'role'));
  });

  test('Sistemde rol yönetimi yetkisi olan son kullanıcı korunur', async () => {
    const tempRoleName = `Geçici Yetkili Rol ${stamp}`;
    const createRole = await api('/api/roles', {
      method: 'POST',
      body: {
        name: tempRoleName,
        description: 'Son yetkili koruma testi',
        permissions: ['roles.manage'],
        modules: ['panel', 'settings'],
      },
    }, adminToken);
    assert.strictEqual(createRole.status, 201);
    tempAdminRoleId = createRole.data.id;

    const createUser = await api('/api/users', {
      method: 'POST',
      body: { name: `Geçici Rol Yetkilisi ${stamp}`, role: tempRoleName, password: 'TempAdmin123' },
    }, adminToken);
    assert.strictEqual(createUser.status, 201);
    tempAdminUserId = createUser.data.id;

    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: tempAdminUserId, password: 'TempAdmin123' },
    });
    assert.strictEqual(loginRes.status, 200);
    const tempToken = loginRes.data.token;

    // Yönetici dışında rol yönetimi yetkisi olan başka kullanıcı olmamalı.
    const others = await pool.query(
      `SELECT COUNT(*)::int AS c
         FROM users u
         JOIN roles r ON r.name = u.role
        WHERE r.permissions ? 'roles.manage'
          AND r.name <> 'Yönetici'
          AND u.id <> $1 AND u.id <> $2`,
      [tempAdminUserId, roleUserId]
    );
    assert.strictEqual(others.rows[0].c, 0, 'Test ortamında beklenmeyen başka rol yetkilisi var');

    const adminRoleId = systemRoles.Yönetici.id;
    const adminOriginalPerms = systemRoles.Yönetici.permissions;

    // Yönetici rolünden roles.manage kaldırılır; geçici kullanıcı hâlâ yetkilidir.
    const stripped = await api(`/api/roles/${adminRoleId}`, {
      method: 'PUT',
      body: { permissions: adminOriginalPerms.filter((p) => p !== 'roles.manage') },
    }, tempToken);
    assert.strictEqual(stripped.status, 200);

    // Son yetkili olan geçici rolün roles.manage yetkisi kaldırılamaz.
    const lastRemoval = await api(`/api/roles/${tempAdminRoleId}`, {
      method: 'PUT',
      body: { permissions: [] },
    }, tempToken);
    assert.strictEqual(lastRemoval.status, 400);
    assert.match(lastRemoval.data.error, /en az bir kullanıcı|rol yönetimi/i);

    // Yönetici rolü eski yetkilerine döndürülür.
    const restored = await api(`/api/roles/${adminRoleId}`, {
      method: 'PUT',
      body: { permissions: adminOriginalPerms },
    }, tempToken);
    assert.strictEqual(restored.status, 200);
    assert.ok(restored.data.permissions.includes('roles.manage'));

    const adminAgain = await api('/api/roles', {}, adminToken);
    assert.strictEqual(adminAgain.status, 200);

    const delTempUser = await api(`/api/users/${tempAdminUserId}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(delTempUser.status, 204);
    tempAdminUserId = null;

    const delTempRole = await api(`/api/roles/${tempAdminRoleId}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(delTempRole.status, 204);
    tempAdminRoleId = null;
  });

  test('Atanmamış özel rol silinir ve silme denetim izine yazılır', async () => {
    const delUser = await api(`/api/users/${roleUserId}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(delUser.status, 204);
    roleUserId = null;

    const delRole = await api(`/api/roles/${roleId}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(delRole.status, 204);

    const rolesRes = await api('/api/roles', {}, adminToken);
    assert.strictEqual(rolesRes.status, 200);
    assert.ok(!rolesRes.data.some((r) => r.id === roleId));

    const auditRes = await api('/api/audit-logs?entityType=role&action=DELETE&limit=200', {}, adminToken);
    assert.strictEqual(auditRes.status, 200);
    assert.ok(auditRes.data.logs.some((l) => l.entityId === roleId && l.action === 'DELETE'));
    roleId = null;
  });
});
