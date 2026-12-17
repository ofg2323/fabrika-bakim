// Bildirim ayarları: varsayılanlar, normalizasyon, doğrulama ve kalıcılık.
//
// Ayarlar `notification_settings` tablosunda tek satırda (id = 1) JSONB olarak
// tutulur. API'ye dönerken SMTP şifresi ve webhook tokenları maskelenir.
'use strict';

const pool = require('../../db/pool');

const ALLOWED_ROLES = ['Yönetici', 'Teknisyen', 'Depo Sorumlusu'];
const CHANNELS = ['email', 'sms', 'whatsapp'];

const RULE_KEYS = [
  'maintenanceDue',
  'faultAssigned',
  'workOrderAssigned',
  'criticalStock',
  'inspectionDue',
  'extMaintenanceDue',
  'calibrationDue',
];

const TEMPLATE_KEYS = [...RULE_KEYS, 'dailySummary', 'weeklySummary', 'test'];

const DEFAULT_SMTP = {
  host: '',
  port: 587,
  secure: false,
  user: '',
  pass: '',
  fromName: 'Fabrika Bakım',
  fromEmail: '',
  rejectUnauthorized: true,
};

const DEFAULT_CHANNELS = {
  sms: { webhookUrl: '', token: '', sender: '' },
  whatsapp: { webhookUrl: '', token: '', sender: '' },
};

const DEFAULT_AUDIENCE = {
  roles: ['Yönetici'],
  emails: [],
  phones: [],
};

const DEFAULT_RULES = {
  maintenanceDue: { enabled: true, daysBefore: 3, includeOverdue: true, channel: 'email' },
  faultAssigned: { enabled: true, channel: 'email' },
  workOrderAssigned: { enabled: true, channel: 'email' },
  criticalStock: { enabled: true, channel: 'email' },
  inspectionDue: { enabled: true, daysBefore: 30, includeOverdue: true, channel: 'email' },
  extMaintenanceDue: { enabled: true, daysBefore: 30, includeOverdue: true, channel: 'email' },
  calibrationDue: { enabled: true, daysBefore: 30, includeOverdue: true, channel: 'email' },
};

const DEFAULT_SUMMARY = {
  dailyEnabled: false,
  dailyTime: '08:00',
  weeklyEnabled: false,
  weeklyDay: 1,
  weeklyTime: '08:00',
  recipients: [],
};

const DEFAULT_TEMPLATES = {
  maintenanceDue: {
    subject: 'Bakım zamanı: {{assetName}} ({{dueDate}})',
    body: `Sayın {{recipientName}},

{{assetName}} ({{assetCode}}) için planlı bakım zamanı yaklaşıyor.

Vade tarihi : {{dueDate}}
Durum       : {{dueStatus}}
Grup        : {{groupName}}
Lokasyon    : {{location}}

Lütfen bakım planını kontrol edin ve iş emrini İş Emirleri ekranından takip edin.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  faultAssigned: {
    subject: 'Yeni arıza ataması: {{trackingNo}} — {{assetName}}',
    body: `Sayın {{recipientName}},

Size yeni bir arıza atandı.

Takip No   : {{trackingNo}}
Varlık     : {{assetName}} ({{assetCode}})
Arıza      : {{title}}
Öncelik    : {{priority}}
Bildirim   : {{reportedDate}}

Arıza detayını ve müdahale kaydını Arızalar ekranından görüntüleyebilirsiniz.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  workOrderAssigned: {
    subject: 'Yeni iş emri ataması: {{trackingNo}} — {{assetName}}',
    body: `Sayın {{recipientName}},

Size yeni bir iş emri atandı.

Takip No   : {{trackingNo}}
Varlık     : {{assetName}} ({{assetCode}})
Tip        : {{type}}
Öncelik    : {{priority}}
Planlanan  : {{plannedDate}}
Vade       : {{dueDate}}

İş emrini "Benim İşlerim" ekranından başlatabilirsiniz.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  criticalStock: {
    subject: 'Kritik stok: {{materialName}}',
    body: `Sayın {{recipientName}},

Aşağıdaki malzeme minimum stok seviyesinin altına düştü.

Malzeme    : {{materialName}}
Mevcut     : {{qty}} {{unit}}
Minimum    : {{minQty}} {{unit}}
Eksik      : {{shortage}} {{unit}}

Lütfen ihtiyaç listesini ve satın alma sürecini kontrol edin.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  inspectionDue: {
    subject: 'Yasal muayene zamanı: {{assetName}} ({{dueDate}})',
    body: `Sayın {{recipientName}},

{{assetName}} ({{assetCode}}) için yasal muayene zamanı yaklaşıyor.

Vade tarihi : {{dueDate}}
Durum       : {{dueStatus}}
Grup        : {{groupName}}
Lokasyon    : {{location}}

Lütfen muayene planını ve ilgili evrakları kontrol edin.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  extMaintenanceDue: {
    subject: 'Dış bakım zamanı: {{assetName}} ({{dueDate}})',
    body: `Sayın {{recipientName}},

{{assetName}} ({{assetCode}}) için dış bakım (taşeron servis) zamanı yaklaşıyor.

Vade tarihi : {{dueDate}}
Durum       : {{dueStatus}}
Grup        : {{groupName}}
Lokasyon    : {{location}}

Lütfen servis planını ve sözleşme kapsamını kontrol edin.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  calibrationDue: {
    subject: 'Kalibrasyon zamanı: {{assetName}} ({{dueDate}})',
    body: `Sayın {{recipientName}},

{{assetName}} ({{assetCode}}) için kalibrasyon zamanı yaklaşıyor.

Vade tarihi : {{dueDate}}
Durum       : {{dueStatus}}
Grup        : {{groupName}}
Lokasyon    : {{location}}

Lütfen kalibrasyon planını ve akredite laboratuvar randevusunu kontrol edin.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  dailySummary: {
    subject: 'Günlük bakım özeti — {{date}}',
    body: `Sayın {{recipientName}},

{{date}} tarihli bakım yönetimi özeti:

Açık iş emri            : {{openWorkOrders}}
Geciken iş emri         : {{overdueWorkOrders}}
Bugün tamamlanan        : {{completedWorkOrders}}
Bugün açılan arıza      : {{newFaults}}
Açık arıza              : {{openFaults}}
Kritik stok kalemi      : {{criticalStock}}
Yaklaşan bakım (7 gün)  : {{dueMaintenance}}
Yaklaşan muayene (30 g) : {{dueInspections}}
Yaklaşan kalibrasyon    : {{dueCalibrations}}

Detaylı raporlar için Raporlar ekranını kullanabilirsiniz.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  weeklySummary: {
    subject: 'Haftalık bakım özeti — {{date}}',
    body: `Sayın {{recipientName}},

{{fromDate}} – {{toDate}} dönemi bakım yönetimi özeti:

Tamamlanan iş emri       : {{completedWorkOrders}}
Açılan arıza             : {{newFaults}}
Çözülen arıza            : {{resolvedFaults}}
Yapılan bakım kaydı      : {{maintenanceRecords}}
Kritik stok kalemi       : {{criticalStock}}
Geciken iş emri (şu an)  : {{overdueWorkOrders}}
Yaklaşan bakım (7 gün)   : {{dueMaintenance}}
Yaklaşan muayene (30 g)  : {{dueInspections}}
Yaklaşan kalibrasyon     : {{dueCalibrations}}

Detaylı raporlar için Raporlar ekranını kullanabilirsiniz.

Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.`,
  },
  test: {
    subject: 'Fabrika Bakım — test e-postası',
    body: `Bu bir test bildirimidir.

SMTP ayarları doğru çalışıyorsa bu mesajı aldınız. Gönderim zamanı: {{date}} {{time}}

Fabrika Bakım Yönetimi`,
  },
};

function str(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return value === 'true' || value === '1' || value === 1;
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(str(value).trim());
}

function normalizeEmail(value) {
  const s = str(value).trim().toLowerCase();
  return isEmail(s) ? s : '';
}

function normalizePhone(value) {
  return str(value).replace(/[^\d+]/g, '').slice(0, 32);
}

function normalizeEmailList(value) {
  const list = Array.isArray(value) ? value : str(value).split(/[;,]/);
  return [...new Set(list.map(normalizeEmail).filter(Boolean))];
}

function normalizePhoneList(value) {
  const list = Array.isArray(value) ? value : str(value).split(/[;,]/);
  return [...new Set(list.map(normalizePhone).filter(Boolean))];
}

function normalizeRoles(value, allowedRoles = ALLOWED_ROLES) {
  const list = Array.isArray(value) ? value : [];
  const allowed = new Set(Array.isArray(allowedRoles) ? allowedRoles : ALLOWED_ROLES);
  return [...new Set(list.map((r) => str(r).trim()).filter((r) => allowed.has(r)))];
}

function normalizeChannel(value, fallback = 'email') {
  return CHANNELS.includes(value) ? value : fallback;
}

function normalizeTime(value, fallback) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(str(value)) ? str(value) : fallback;
}

function normalizeWebhook(raw = {}) {
  const url = str(raw.webhookUrl).trim();
  return {
    webhookUrl: /^https?:\/\/\S+$/i.test(url) ? url : '',
    token: str(raw.token),
    sender: str(raw.sender).trim(),
  };
}

function normalizeSmtp(raw = {}) {
  return {
    host: str(raw.host).trim(),
    port: clampInt(raw.port, 1, 65535, 587),
    secure: bool(raw.secure, false),
    user: str(raw.user).trim(),
    pass: str(raw.pass),
    fromName: str(raw.fromName, DEFAULT_SMTP.fromName).trim() || DEFAULT_SMTP.fromName,
    fromEmail: normalizeEmail(raw.fromEmail),
    rejectUnauthorized: bool(raw.rejectUnauthorized, true),
  };
}

function normalizeSettings(raw = {}, allowedRoles = ALLOWED_ROLES) {
  const rulesRaw = raw.rules && typeof raw.rules === 'object' ? raw.rules : {};
  const templatesRaw = raw.templates && typeof raw.templates === 'object' ? raw.templates : {};
  const summaryRaw = raw.summary && typeof raw.summary === 'object' ? raw.summary : {};
  const audienceRaw = raw.audience && typeof raw.audience === 'object' ? raw.audience : {};
  const channelsRaw = raw.channels && typeof raw.channels === 'object' ? raw.channels : {};
  const smtpRaw = raw.smtp && typeof raw.smtp === 'object' ? raw.smtp : {};

  const rules = {};
  for (const key of RULE_KEYS) {
    const def = DEFAULT_RULES[key];
    const item = rulesRaw[key] && typeof rulesRaw[key] === 'object' ? rulesRaw[key] : {};
    rules[key] = {
      enabled: bool(item.enabled, def.enabled),
      channel: normalizeChannel(item.channel, def.channel),
      ...(def.daysBefore !== undefined
        ? { daysBefore: clampInt(item.daysBefore, 0, 365, def.daysBefore) }
        : {}),
      ...(def.includeOverdue !== undefined
        ? { includeOverdue: bool(item.includeOverdue, def.includeOverdue) }
        : {}),
      roles: normalizeRoles(item.roles, allowedRoles),
      emails: normalizeEmailList(item.emails),
      phones: normalizePhoneList(item.phones),
    };
  }

  const templates = {};
  for (const key of TEMPLATE_KEYS) {
    const def = DEFAULT_TEMPLATES[key];
    const item = templatesRaw[key] && typeof templatesRaw[key] === 'object' ? templatesRaw[key] : {};
    templates[key] = {
      subject: str(item.subject, def.subject).slice(0, 300),
      body: str(item.body, def.body).slice(0, 10000),
    };
  }

  return {
    enabled: bool(raw.enabled, false),
    smtp: normalizeSmtp(smtpRaw),
    rules,
    templates,
    summary: {
      dailyEnabled: bool(summaryRaw.dailyEnabled, DEFAULT_SUMMARY.dailyEnabled),
      dailyTime: normalizeTime(summaryRaw.dailyTime, DEFAULT_SUMMARY.dailyTime),
      weeklyEnabled: bool(summaryRaw.weeklyEnabled, DEFAULT_SUMMARY.weeklyEnabled),
      weeklyDay: clampInt(summaryRaw.weeklyDay, 1, 7, DEFAULT_SUMMARY.weeklyDay),
      weeklyTime: normalizeTime(summaryRaw.weeklyTime, DEFAULT_SUMMARY.weeklyTime),
      recipients: normalizeEmailList(summaryRaw.recipients),
    },
    audience: {
      roles: normalizeRoles(audienceRaw.roles, allowedRoles).length
        ? normalizeRoles(audienceRaw.roles, allowedRoles)
        : [...DEFAULT_AUDIENCE.roles],
      emails: normalizeEmailList(audienceRaw.emails),
      phones: normalizePhoneList(audienceRaw.phones),
    },
    channels: {
      sms: normalizeWebhook(channelsRaw.sms),
      whatsapp: normalizeWebhook(channelsRaw.whatsapp),
    },
    scanTime: normalizeTime(raw.scanTime, '07:30'),
    lastScanAt: raw.lastScanAt || null,
    updatedAt: raw.updatedAt || null,
  };
}

// Üretimde SMTP bilgileri ortam değişkenleriyle de verilebilir; bu durumda
// ortam değerleri veritabanındaki değerlerin önüne geçer.
function smtpFromEnv(base) {
  if (!process.env.SMTP_HOST) return { smtp: base, envManaged: false };
  return {
    envManaged: true,
    smtp: normalizeSmtp({
      ...base,
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT || base.port,
      secure: process.env.SMTP_SECURE !== undefined ? process.env.SMTP_SECURE : base.secure,
      user: process.env.SMTP_USER !== undefined ? process.env.SMTP_USER : base.user,
      pass: process.env.SMTP_PASS !== undefined ? process.env.SMTP_PASS : base.pass,
      fromName: process.env.SMTP_FROM_NAME || base.fromName,
      fromEmail: process.env.SMTP_FROM_EMAIL || base.fromEmail,
      rejectUnauthorized: process.env.SMTP_REJECT_UNAUTHORIZED !== undefined
        ? process.env.SMTP_REJECT_UNAUTHORIZED
        : base.rejectUnauthorized,
    }),
  };
}

async function getAllowedRoles() {
  try {
    const { rows } = await pool.query('SELECT name FROM roles ORDER BY name ASC');
    if (rows.length) return rows.map((r) => r.name);
  } catch (_) {
    // Tablo henüz yoksa (ör. eski migration durumu) yerleşik rollere düş.
  }
  return ALLOWED_ROLES;
}

async function getSettings() {
  let { rows } = await pool.query('SELECT * FROM notification_settings WHERE id = 1');
  if (!rows[0]) {
    await pool.query('INSERT INTO notification_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
    ({ rows } = await pool.query('SELECT * FROM notification_settings WHERE id = 1'));
  }
  const row = rows[0] || {};
  const allowedRoles = await getAllowedRoles();
  const normalized = normalizeSettings({
    ...row,
    scanTime: row.scan_time,
    lastScanAt: row.last_scan_at,
    updatedAt: row.updated_at,
  }, allowedRoles);
  const { smtp, envManaged } = smtpFromEnv(normalized.smtp);
  return { ...normalized, smtp, smtpFromEnv: envManaged };
}

/**
 * Gelen ayarları mevcut ayarlarla birleştirir. Boş bırakılan SMTP şifresi ve
 * webhook tokenı mevcut değeri korur (arayüzde maskelenmiş gösterilir).
 */
async function saveSettings(input = {}) {
  const current = await getSettings();
  const allowedRoles = await getAllowedRoles();
  const merged = normalizeSettings({
    ...current,
    ...input,
    smtp: {
      ...current.smtp,
      ...(input.smtp && typeof input.smtp === 'object' ? input.smtp : {}),
      pass: input.smtp && input.smtp.pass ? input.smtp.pass : current.smtp.pass,
    },
    rules: { ...current.rules, ...(input.rules || {}) },
    templates: { ...current.templates, ...(input.templates || {}) },
    summary: { ...current.summary, ...(input.summary || {}) },
    audience: { ...current.audience, ...(input.audience || {}) },
    channels: {
      sms: { ...current.channels.sms, ...(input.channels?.sms || {}) },
      whatsapp: { ...current.channels.whatsapp, ...(input.channels?.whatsapp || {}) },
    },
  }, allowedRoles);

  if (merged.smtp.host && !/^[a-zA-Z0-9._-]+$/.test(merged.smtp.host)) {
    const err = new Error('SMTP sunucu adresi geçersiz.');
    err.status = 400;
    throw err;
  }
  if (merged.smtp.fromEmail && !isEmail(merged.smtp.fromEmail)) {
    const err = new Error('Gönderen e-posta adresi geçersiz.');
    err.status = 400;
    throw err;
  }
  if (merged.smtp.host && !merged.smtp.fromEmail) {
    const err = new Error('SMTP kullanılırken gönderen e-posta adresi zorunludur.');
    err.status = 400;
    throw err;
  }

  await pool.query(
    `UPDATE notification_settings SET
       enabled = $1,
       smtp = $2::jsonb,
       rules = $3::jsonb,
       templates = $4::jsonb,
       summary = $5::jsonb,
       audience = $6::jsonb,
       channels = $7::jsonb,
       scan_time = $8,
       updated_at = now()
     WHERE id = 1`,
    [
      merged.enabled,
      JSON.stringify(merged.smtp),
      JSON.stringify(merged.rules),
      JSON.stringify(merged.templates),
      JSON.stringify(merged.summary),
      JSON.stringify(merged.audience),
      JSON.stringify(merged.channels),
      merged.scanTime,
    ]
  );

  return getSettings();
}

function maskSettings(settings) {
  return {
    ...settings,
    smtp: {
      ...settings.smtp,
      pass: '',
      hasPassword: Boolean(settings.smtp.pass),
    },
    channels: {
      sms: { ...settings.channels.sms, token: '', hasToken: Boolean(settings.channels.sms.token) },
      whatsapp: {
        ...settings.channels.whatsapp,
        token: '',
        hasToken: Boolean(settings.channels.whatsapp.token),
      },
    },
  };
}

module.exports = {
  ALLOWED_ROLES,
  CHANNELS,
  RULE_KEYS,
  TEMPLATE_KEYS,
  DEFAULT_TEMPLATES,
  DEFAULT_RULES,
  DEFAULT_SUMMARY,
  getSettings,
  saveSettings,
  normalizeSettings,
  maskSettings,
  isEmail,
  normalizeEmail,
  normalizePhone,
};
