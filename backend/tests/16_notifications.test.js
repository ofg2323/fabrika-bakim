const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, getAdminToken, pool } = require('./helpers');
const { normalizeSettings } = require('../src/modules/notifications/notification.config');
const { renderTemplate } = require('../src/modules/notifications/notification.service');

const stamp = Date.now();
const audienceEmail = `bildirim-test-${stamp}@example.com`;

function ruleSet(overrides = {}) {
  const keys = [
    'maintenanceDue',
    'faultAssigned',
    'workOrderAssigned',
    'criticalStock',
    'inspectionDue',
    'extMaintenanceDue',
    'calibrationDue',
  ];
  const rules = {};
  for (const key of keys) {
    rules[key] = { enabled: false, channel: 'email' };
  }
  return { ...rules, ...overrides };
}

describe('Modül 23: Bildirimler (P2)', () => {
  let adminToken;
  let techToken;
  let techUserId;
  let depoToken;
  let materialId;
  let notifyUserId;
  let queuedRowId;

  before(async () => {
    const auth = await getAdminToken();
    adminToken = auth.token;

    // Test yöneticisine ait iletişim bilgisi varsa temizle: alıcı çözümlemesi
    // yalnızca testte tanımladığımız adresi kullansın.
    await pool.query("UPDATE users SET email = NULL, phone = NULL WHERE name = 'Test Yöneticisi'");

    // Bildirim ayarlarını ve kuyruğu bilinen bir duruma getir.
    await pool.query(
      `UPDATE notification_settings SET
         enabled = false, smtp = '{}'::jsonb, rules = '{}'::jsonb, templates = '{}'::jsonb,
         summary = '{}'::jsonb, audience = '{}'::jsonb, channels = '{}'::jsonb,
         scan_time = '07:30', last_scan_at = NULL
       WHERE id = 1`
    );
    await pool.query("DELETE FROM notification_outbox WHERE recipient LIKE '%bildirim-test-%'");

    const techRes = await api('/api/users', {
      method: 'POST',
      body: {
        name: `Bildirim Test Teknisyen_${stamp}`,
        role: 'Teknisyen',
        password: 'notify-tech-123',
        email: `bildirim-teknisyen-${stamp}@example.com`,
        phone: '+90 555 000 11 22',
      },
    }, adminToken);
    assert.strictEqual(techRes.status, 201);
    techUserId = techRes.data.id;
    assert.strictEqual(techRes.data.email, `bildirim-teknisyen-${stamp}@example.com`);
    assert.strictEqual(techRes.data.phone, '+90 555 000 11 22');

    const techLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: techUserId, password: 'notify-tech-123' },
    });
    assert.strictEqual(techLogin.status, 200);
    techToken = techLogin.data.token;

    const depoRes = await api('/api/users', {
      method: 'POST',
      body: { name: `Bildirim Test Depo_${stamp}`, role: 'Depo Sorumlusu', password: 'notify-depo-123' },
    }, adminToken);
    assert.strictEqual(depoRes.status, 201);
    const depoLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { userId: depoRes.data.id, password: 'notify-depo-123' },
    });
    assert.strictEqual(depoLogin.status, 200);
    depoToken = depoLogin.data.token;

    const matRes = await api('/api/materials', {
      method: 'POST',
      body: {
        name: `Bildirim Test Malzeme ${stamp}`,
        unit: 'adet',
        qty: 1,
        minQty: 10,
        unitCost: 12.5,
      },
    }, adminToken);
    assert.strictEqual(matRes.status, 201);
    materialId = matRes.data.id;
  });

  after(async () => {
    await pool.query("DELETE FROM notification_outbox WHERE recipient LIKE '%bildirim-test-%' OR recipient LIKE '%bildirim-teknisyen-%'");
    await pool.query(
      `UPDATE notification_settings SET
         enabled = false, smtp = '{}'::jsonb, rules = '{}'::jsonb, templates = '{}'::jsonb,
         summary = '{}'::jsonb, audience = '{}'::jsonb, channels = '{}'::jsonb,
         scan_time = '07:30', last_scan_at = NULL
       WHERE id = 1`
    );
    if (materialId) await api(`/api/materials/${materialId}`, { method: 'DELETE' }, adminToken).catch(() => {});
    for (const id of [techUserId, notifyUserId]) {
      if (id) await api(`/api/users/${id}`, { method: 'DELETE' }, adminToken).catch(() => {});
    }
  });

  test('Şablon motoru değişkenleri doldurur, bilinmeyen değişkeni boş bırakır', () => {
    const result = renderTemplate(
      { subject: 'Merhaba {{recipientName}}', body: '{{assetName}} / {{missing}}' },
      { recipientName: 'Ömer', assetName: 'Kompresör' }
    );
    assert.strictEqual(result.subject, 'Merhaba Ömer');
    assert.strictEqual(result.body, 'Kompresör / ');
  });

  test('Ayar normalizasyonu geçersiz değerleri varsayılana çeker', () => {
    const normalized = normalizeSettings({
      scanTime: '99:99',
      smtp: { port: 'abc', fromEmail: 'gecersiz' },
      summary: { weeklyDay: 99 },
    });
    assert.strictEqual(normalized.scanTime, '07:30');
    assert.strictEqual(normalized.smtp.port, 587);
    assert.strictEqual(normalized.smtp.fromEmail, '');
    assert.strictEqual(normalized.summary.weeklyDay, 7);
  });

  test('Varsayılan ayarlar SMTP şifresini maskeleyerek döner', async () => {
    const res = await api('/api/notifications/settings', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.enabled, false);
    assert.strictEqual(res.data.scanTime, '07:30');
    assert.ok(res.data.rules && res.data.rules.maintenanceDue);
    assert.strictEqual(res.data.rules.maintenanceDue.enabled, true);
    assert.ok(res.data.templates.criticalStock.body.includes('{{materialName}}'));
    assert.strictEqual(res.data.smtp.pass, '');
    assert.strictEqual(res.data.smtp.hasPassword, false);
    assert.deepStrictEqual(res.data.audience.roles, ['Yönetici']);
  });

  test('Teknisyen ve depo sorumlusu bildirim uçlarına erişemez (403)', async () => {
    for (const token of [techToken, depoToken]) {
      const settings = await api('/api/notifications/settings', {}, token);
      assert.strictEqual(settings.status, 403);
      const scan = await api('/api/notifications/scan', { method: 'POST', body: { process: false } }, token);
      assert.strictEqual(scan.status, 403);
    }
  });

  test('Geçersiz gönderen e-posta adresi 400 döner', async () => {
    const res = await api('/api/notifications/settings', {
      method: 'PUT',
      body: { smtp: { host: 'smtp.example.com', fromEmail: 'gecersiz-adres' } },
    }, adminToken);
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /e-posta/i);
  });

  test('Bildirimler kapalıyken tarama disabled döner', async () => {
    const res = await api('/api/notifications/scan', { method: 'POST', body: { process: false } }, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.disabled, true);
    assert.strictEqual(res.data.created, 0);
  });

  test('Kullanıcı e-posta ve telefonuyla oluşturulur; e-posta küçük harfe çevrilir', async () => {
    const res = await api('/api/users', {
      method: 'POST',
      body: {
        name: `Bildirim Alici_${stamp}`,
        role: 'Yönetici',
        password: 'notify-user-123',
        email: `  BILDIRIM-ALICI-${stamp}@EXAMPLE.COM `,
        phone: '+90 (555) 111 22 33',
      },
    }, adminToken);
    assert.strictEqual(res.status, 201);
    notifyUserId = res.data.id;
    assert.strictEqual(res.data.email, `bildirim-alici-${stamp}@example.com`);
    assert.strictEqual(res.data.phone, '+90 (555) 111 22 33');
  });

  test('Geçersiz kullanıcı e-postası 400 döner', async () => {
    const res = await api('/api/users', {
      method: 'POST',
      body: { name: `Bildirim Gecersiz_${stamp}`, role: 'Teknisyen', password: 'notify-bad-123', email: 'eposta-degil' },
    }, adminToken);
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /e-posta/i);
  });

  test('Aynı e-posta ikinci kullanıcıya atanamaz', async () => {
    const res = await api('/api/users', {
      method: 'POST',
      body: {
        name: `Bildirim Mukerrer_${stamp}`,
        role: 'Teknisyen',
        password: 'notify-dup-123',
        email: `bildirim-alici-${stamp}@example.com`,
      },
    }, adminToken);
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /zaten mevcut/i);
  });

  test('Kullanıcı güncellemesi telefonu ve e-postayı değiştirir', async () => {
    const res = await api(`/api/users/${techUserId}`, {
      method: 'PUT',
      body: { phone: '+90 555 444 33 22', email: `bildirim-teknisyen2-${stamp}@example.com` },
    }, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.phone, '+90 555 444 33 22');
    assert.strictEqual(res.data.email, `bildirim-teknisyen2-${stamp}@example.com`);

    const list = await api('/api/users', {}, adminToken);
    assert.strictEqual(list.status, 200);
    const row = list.data.find((u) => u.id === techUserId);
    assert.ok(row);
    assert.strictEqual(row.phone, '+90 555 444 33 22');
    assert.strictEqual(row.email, `bildirim-teknisyen2-${stamp}@example.com`);
  });

  test('SMTP tanımsızken test e-postası anlaşılır hata döner', async () => {
    const res = await api('/api/notifications/test-email', {
      method: 'POST',
      body: { to: audienceEmail },
    }, adminToken);
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /SMTP/i);
  });

  test('Bildirim ayarları kaydedilir ve normalize edilir', async () => {
    const res = await api('/api/notifications/settings', {
      method: 'PUT',
      body: {
        enabled: true,
        scanTime: '06:45',
        audience: { roles: ['Yönetici'], emails: [audienceEmail], phones: [] },
        summary: { dailyEnabled: false, weeklyEnabled: false, recipients: [] },
        rules: ruleSet({
          criticalStock: { enabled: true, channel: 'email' },
        }),
        templates: {
          criticalStock: {
            subject: 'Kritik stok: {{materialName}}',
            body: 'Sayın {{recipientName}}, {{materialName}} için eksik {{shortage}} {{unit}}.',
          },
        },
      },
    }, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.enabled, true);
    assert.strictEqual(res.data.scanTime, '06:45');
    assert.strictEqual(res.data.rules.criticalStock.enabled, true);
    assert.strictEqual(res.data.rules.maintenanceDue.enabled, false);
    assert.deepStrictEqual(res.data.audience.emails, [audienceEmail]);
    assert.strictEqual(res.data.templates.criticalStock.subject, 'Kritik stok: {{materialName}}');
  });

  test('Tarama kritik stok bildirimini kuyruğa yazar', async () => {
    const res = await api('/api/notifications/scan', { method: 'POST', body: { process: false } }, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.disabled, false);
    assert.ok(res.data.created >= 1);
    assert.ok((res.data.byKind.criticalStock || 0) >= 1);

    const { rows } = await pool.query(
      `SELECT id, subject, body, status, attempts FROM notification_outbox
        WHERE recipient = $1 AND kind = 'criticalStock' AND subject LIKE '%Bildirim Test Malzeme%'
        ORDER BY created_at DESC LIMIT 1`,
      [audienceEmail]
    );
    assert.ok(rows[0], 'Kritik stok bildirimi kuyrukta bulunamadı.');
    queuedRowId = rows[0].id;
    assert.strictEqual(rows[0].status, 'Bekliyor');
    assert.match(rows[0].subject, /Bildirim Test Malzeme/);
    assert.match(rows[0].body, /eksik 9 adet/);
  });

  test('Aynı gün ikinci tarama mükerrer bildirim üretmez', async () => {
    const res = await api('/api/notifications/scan', { method: 'POST', body: { process: false } }, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.created, 0);
    assert.ok(res.data.skipped >= 1);
  });

  test('Gönderim geçmişi listelenir ve durum bilgisi döner', async () => {
    const res = await api('/api/notifications/outbox?kind=criticalStock&q=bildirim-test', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data));
    assert.ok(res.data.length >= 1);
    const row = res.data.find((r) => r.id === queuedRowId);
    assert.ok(row);
    assert.strictEqual(row.channel, 'email');
    assert.strictEqual(row.status, 'Bekliyor');
    assert.ok(row.maxAttempts >= 1);
    assert.ok(res.headers.get('x-total-count'));
  });

  test('Durum ucu kanal ve kuyruk özetini döner', async () => {
    const res = await api('/api/notifications/status', {}, adminToken);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.enabled, true);
    assert.strictEqual(res.data.smtpConfigured, false);
    assert.ok(res.data.pending >= 1);
    assert.ok(res.data.lastScanAt);
  });

  test('Başarısız bildirim yeniden kuyruğa alınır', async () => {
    await pool.query(
      "UPDATE notification_outbox SET status = 'Hata', attempts = 3, last_error = 'test hatası' WHERE id = $1",
      [queuedRowId]
    );
    const res = await api(`/api/notifications/outbox/${queuedRowId}/retry`, { method: 'POST' }, adminToken);
    assert.strictEqual(res.status, 200);
    const { rows } = await pool.query(
      'SELECT status, attempts, last_error FROM notification_outbox WHERE id = $1',
      [queuedRowId]
    );
    assert.strictEqual(rows[0].status, 'Bekliyor');
    assert.strictEqual(rows[0].attempts, 0);
    assert.strictEqual(rows[0].last_error, null);
  });

  test('Geçersiz kimlikle bildirim işlemi 404 döner', async () => {
    const res = await api('/api/notifications/outbox/gecersiz-id/retry', { method: 'POST' }, adminToken);
    assert.strictEqual(res.status, 404);
  });

  test('Bildirim geçmiş kaydı silinebilir', async () => {
    const res = await api(`/api/notifications/outbox/${queuedRowId}`, { method: 'DELETE' }, adminToken);
    assert.strictEqual(res.status, 204);
    const { rows } = await pool.query('SELECT id FROM notification_outbox WHERE id = $1', [queuedRowId]);
    assert.strictEqual(rows.length, 0);
  });

  test('Özet alıcısı yoksa manuel gönderim 400 döner', async () => {
    await pool.query(
      "UPDATE users SET email = NULL WHERE name = 'Test Yöneticisi' OR email LIKE '%bildirim-%'"
    );
    // Test veritabanında başka bir yönetici e-postası kalmışsa özet alıcısı
    // bulunmaması için tüm e-postaları geçici olarak temizle.
    await pool.query('UPDATE users SET email = NULL WHERE email IS NOT NULL');
    const res = await api('/api/notifications/summary', {
      method: 'POST',
      body: { type: 'daily' },
    }, adminToken);
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /alıcı/i);
  });

  test('Bildirimler kapalıyken manuel özet 400 döner', async () => {
    await pool.query('UPDATE notification_settings SET enabled = false WHERE id = 1');
    const res = await api('/api/notifications/summary', {
      method: 'POST',
      body: { type: 'weekly' },
    }, adminToken);
    assert.strictEqual(res.status, 400);
    assert.match(res.data.error, /kapalı/i);
  });
});
