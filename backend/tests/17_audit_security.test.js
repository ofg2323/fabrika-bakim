const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, getAdminToken, pool } = require('./helpers');

// Yerel (kullanıcının saat dilimindeki) YYYY-MM-DD; denetim filtresi tarih bazlı çalışır.
function localDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Denetim kaydı yanıt tamamlandıktan sonra (finish olayında) yazılır; kısa bir
// gecikme olabileceği için kayıt görünene kadar bekleriz.
async function waitForAudit(sql, params, label, tries = 25) {
  for (let i = 0; i < tries; i++) {
    const { rows } = await pool.query(sql, params);
    if (rows[0]) return rows[0];
    await new Promise(r => setTimeout(r, 100));
  }
  assert.fail(label);
}

describe('Modül 17: P4 Güvenlik ve Denetim İzi Derinleştirme', () => {
  let adminToken;
  let adminUser;
  let technicianToken;
  let technicianUser;
  const stamp = Date.now();
  let supplierId = null;
  let groupId = null;
  let originalCompanyName = null;

  before(async () => {
    const auth = await getAdminToken();
    adminToken = auth.token;
    adminUser = auth.admin;

    const techRes = await api('/api/users', {
      method: 'POST',
      body: {
        name: `P4 Denetim Teknisyeni ${stamp}`,
        role: 'Teknisyen',
        password: 'denetim-teknik-123',
      },
    }, adminToken);
    assert.strictEqual(techRes.status, 201);
    technicianUser = techRes.data;

    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: technicianUser.id, password: 'denetim-teknik-123' },
    }, false);
    assert.strictEqual(loginRes.status, 200);
    technicianToken = loginRes.data.token;

    const settingsRes = await api('/api/settings', {}, adminToken);
    if (settingsRes.status === 200) originalCompanyName = settingsRes.data.companyName || null;
  });

  after(async () => {
    try {
      if (supplierId) await api(`/api/suppliers/${supplierId}`, { method: 'DELETE' }, adminToken);
    } catch (_) {}
    try {
      if (groupId) await api(`/api/asset-groups/${groupId}`, { method: 'DELETE' }, adminToken);
    } catch (_) {}
    try {
      if (technicianUser) await api(`/api/users/${technicianUser.id}`, { method: 'DELETE' }, adminToken);
    } catch (_) {}
    try {
      if (originalCompanyName !== null) {
        await api('/api/settings', {
          method: 'PUT',
          body: { companyName: originalCompanyName },
        }, adminToken);
      }
    } catch (_) {}
  });

  test('Başarılı giriş denetim kaydı (LOGIN) oluşturur', async () => {
    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: adminUser.id, password: 'test-password-123' },
    }, false);
    assert.strictEqual(loginRes.status, 200);

    const row = await waitForAudit(
      `SELECT * FROM audit_logs
       WHERE action = 'LOGIN' AND user_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [adminUser.id],
      'LOGIN denetim kaydı bulunmalı'
    );
    assert.strictEqual(row.entity_type, 'auth');
    assert.ok(row.ip_address);
  });

  test('Başarısız giriş LOGIN_FAILED olarak kaydedilir ve şifre saklanmaz', async () => {
    const bad = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: adminUser.id, password: 'yanlis-sifre-999' },
    }, false);
    assert.strictEqual(bad.status, 401);

    const row = await waitForAudit(
      `SELECT * FROM audit_logs
       WHERE action = 'LOGIN_FAILED' AND user_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [adminUser.id],
      'LOGIN_FAILED kaydı bulunmalı'
    );
    const details = JSON.stringify(row.details || {});
    assert.ok(!details.includes('yanlis-sifre-999'), 'Şifre denetim kaydına yazılmamalı');
  });

  test('Bilinmeyen kullanıcı ile giriş denemesi de kaydedilir', async () => {
    const before = await pool.query(
      `SELECT COUNT(*)::int AS c FROM audit_logs
       WHERE action = 'LOGIN_FAILED' AND details->>'reason' = 'unknown_user'`
    );

    const res = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: '00000000-0000-4000-8000-000000000000', password: 'deneme-123' },
    }, false);
    assert.strictEqual(res.status, 401);

    const afterRes = await pool.query(
      `SELECT COUNT(*)::int AS c FROM audit_logs
       WHERE action = 'LOGIN_FAILED' AND details->>'reason' = 'unknown_user'`
    );
    let afterCount = afterRes.rows[0].c;
    for (let i = 0; i < 25 && afterCount <= before.rows[0].c; i++) {
      await new Promise(r => setTimeout(r, 100));
      const poll = await pool.query(
        `SELECT COUNT(*)::int AS c FROM audit_logs
         WHERE action = 'LOGIN_FAILED' AND details->>'reason' = 'unknown_user'`
      );
      afterCount = poll.rows[0].c;
    }
    assert.ok(afterCount > before.rows[0].c, 'Bilinmeyen kullanıcı denemesi kaydedilmeli');
  });

  test('Zayıf şifreler reddedilir (kısa, rakamsız, kullanıcı adını içeren)', async () => {
    const shortRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Zayif Kisa ${stamp}`, role: 'Teknisyen', password: 'kisa1' },
    }, adminToken);
    assert.strictEqual(shortRes.status, 400);
    assert.match(shortRes.data.error, /en az 8 karakter/i);

    const noDigitRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Zayif Rakamsiz ${stamp}`, role: 'Teknisyen', password: 'sadeceharfler' },
    }, adminToken);
    assert.strictEqual(noDigitRes.status, 400);
    assert.match(noDigitRes.data.error, /rakam/i);

    const nameInPassword = await api('/api/users', {
      method: 'POST',
      body: { name: 'Deneme Kullanici', role: 'Teknisyen', password: 'deneme kullanici 123' },
    }, adminToken);
    assert.strictEqual(nameInPassword.status, 400);
    assert.match(nameInPassword.data.error, /kullanıcı adını/i);

    const weakRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Zayif Yaygin ${stamp}`, role: 'Teknisyen', password: 'password123' },
    }, adminToken);
    assert.strictEqual(weakRes.status, 400);
    assert.match(weakRes.data.error, /yaygın/i);
  });

  test('Geçerli şifre ile kullanıcı oluşturulabilir ve güncellemede de politika uygulanır', async () => {
    const okRes = await api('/api/users', {
      method: 'POST',
      body: { name: `P4 Gecerli Kullanici ${stamp}`, role: 'Teknisyen', password: 'gecerli-sifre-123' },
    }, adminToken);
    assert.strictEqual(okRes.status, 201);

    const weakUpdate = await api(`/api/users/${okRes.data.id}`, {
      method: 'PUT',
      body: { password: 'kisa' },
    }, adminToken);
    assert.strictEqual(weakUpdate.status, 400);
    assert.match(weakUpdate.data.error, /en az 8 karakter/i);

    const delRes = await api(`/api/users/${okRes.data.id}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(delRes.status, 204);
  });

  test('Tedarikçi oluşturma otomatik denetim kaydı üretir', async () => {
    const res = await api('/api/suppliers', {
      method: 'POST',
      body: {
        name: `P4 Denetim Tedarikçi ${stamp}`,
        contactPerson: 'Test Kişi',
        phone: '+90 555 000 00 00',
      },
    }, adminToken);
    assert.strictEqual(res.status, 201);
    supplierId = res.data.id;

    const row = await waitForAudit(
      `SELECT * FROM audit_logs
       WHERE entity_type = 'supplier' AND entity_id = $1 AND action = 'CREATE'
       ORDER BY created_at DESC LIMIT 1`,
      [String(supplierId)],
      'Tedarikçi oluşturma kaydı bulunmalı'
    );
    assert.strictEqual(row.user_id, adminUser.id);
    assert.strictEqual(row.details?.veri?.name, `P4 Denetim Tedarikçi ${stamp}`);
  });

  test('Varlık grubu güncellemesi UPDATE olarak kaydedilir', async () => {
    const createRes = await api('/api/asset-groups', {
      method: 'POST',
      body: { name: `P4 Denetim Grubu ${stamp}`, periodDays: 30 },
    }, adminToken);
    assert.strictEqual(createRes.status, 201);
    groupId = createRes.data.id;

    const updateRes = await api(`/api/asset-groups/${groupId}`, {
      method: 'PUT',
      body: { name: `P4 Denetim Grubu Güncel ${stamp}`, periodDays: 15 },
    }, adminToken);
    assert.strictEqual(updateRes.status, 200);

    const row = await waitForAudit(
      `SELECT * FROM audit_logs
       WHERE entity_type = 'asset_group' AND entity_id = $1 AND action = 'UPDATE'
       ORDER BY created_at DESC LIMIT 1`,
      [String(groupId)],
      'Grup güncelleme kaydı bulunmalı'
    );
    assert.strictEqual(row.details?.veri?.periodDays, 15);
  });

  test('Ayarlar güncellemesi denetim kaydına yazılır', async () => {
    const res = await api('/api/settings', {
      method: 'PUT',
      body: { companyName: `Denetim Test A.Ş. ${stamp}` },
    }, adminToken);
    assert.strictEqual(res.status, 200);

    const row = await waitForAudit(
      `SELECT * FROM audit_logs
       WHERE entity_type = 'settings'
       ORDER BY created_at DESC LIMIT 1`,
      [],
      'Ayarlar denetim kaydı bulunmalı'
    );
    assert.strictEqual(row.user_id, adminUser.id);
  });

  test('Denetim meta uç noktası filtre seçenekleri ve özet döner', async () => {
    const res = await api('/api/audit-logs/meta', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data.entityTypes));
    assert.ok(Array.isArray(res.data.actions));
    assert.ok(res.data.actions.includes('LOGIN'));
    assert.ok(res.data.actions.includes('LOGIN_FAILED'));
    assert.ok(res.data.summary);
    assert.ok(res.data.summary.total > 0);
    assert.ok(res.data.summary.loginFailed24h >= 1);
  });

  test('Teknisyen denetim meta uç noktasına erişemez (403)', async () => {
    const res = await api('/api/audit-logs/meta', {}, technicianToken);
    assert.strictEqual(res.status, 403);
  });

  test('Bitiş tarihi filtresi gün sonunu kapsar', async () => {
    const today = localDate();
    const res = await api(`/api/audit-logs?startDate=${today}&endDate=${today}&limit=10`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.logs.length > 0, 'Bugün oluşturulan denetim kayıtları listelenmeli');
  });

  test('Serbest metin araması kullanıcı adına göre filtreler', async () => {
    const res = await api(`/api/audit-logs?q=${encodeURIComponent('Test Yöneticisi')}&limit=5`, {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.logs.length > 0);
    for (const log of res.data.logs) {
      assert.strictEqual(log.userName, 'Test Yöneticisi');
    }
  });

  test('Çıkış işlemi LOGOUT denetim kaydı bırakır', async () => {
    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: technicianUser.id, password: 'denetim-teknik-123' },
    }, false);
    assert.strictEqual(loginRes.status, 200);

    const logoutRes = await api('/api/auth/logout', {
      method: 'POST',
    }, loginRes.data.token);
    assert.strictEqual(logoutRes.status, 200);

    await waitForAudit(
      `SELECT * FROM audit_logs
       WHERE action = 'LOGOUT' AND user_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [technicianUser.id],
      'LOGOUT denetim kaydı bulunmalı'
    );
  });

  test('Denetim saklama süresi yardımcıları doğru çalışır', () => {
    const { resolveRetentionDays } = require('../src/jobs/audit-retention');
    assert.strictEqual(resolveRetentionDays(undefined), 365);
    assert.strictEqual(resolveRetentionDays(''), 365);
    assert.strictEqual(resolveRetentionDays('30'), 30);
    assert.strictEqual(resolveRetentionDays('0'), 0);
    assert.strictEqual(resolveRetentionDays('abc'), 0);
  });
});
