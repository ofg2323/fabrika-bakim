// Bildirim servisi: kural taraması, kuyruk, gönderim, özetler.
//
// Akış:
//   1) Zamanlayıcı (veya "Şimdi Tara") kuralları tarar,
//   2) notification_outbox'a alıcı başına kayıt yazar (dedupe_key ile mükerrer engellenir),
//   3) processOutbox kayıtları SMTP veya webhook kanalıyla gönderir.
'use strict';

const pool = require('../../db/pool');
const { todayStr, addDays, daysBetween, calcNextPlannedDate } = require('../../utils/schedule');
const { getSettings } = require('./notification.config');
const { sendEmail, testEmail, sendWebhook } = require('./notification.channels');
const { isEmail, normalizeEmail, normalizePhone } = require('./notification.config');

const CHANNEL_LABEL = { email: 'E-posta', sms: 'SMS', whatsapp: 'WhatsApp' };

function fmtDate(value) {
  if (!value) return '—';
  const s = String(value).slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : s;
}

function fmtNumber(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('tr-TR', { maximumFractionDigits: digits });
}

function dueStatus(daysLeft) {
  if (daysLeft < 0) return `${Math.abs(daysLeft)} gün gecikti`;
  if (daysLeft === 0) return 'Bugün';
  return `${daysLeft} gün kaldı`;
}

function renderTemplate(template, vars) {
  const source = template && typeof template === 'object' ? template : {};
  const replace = (text) => String(text == null ? '' : text).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const value = vars[key];
    return value === undefined || value === null ? '' : String(value);
  });
  return {
    subject: replace(source.subject || ''),
    body: replace(source.body || ''),
  };
}

async function getCompanyName() {
  try {
    const { rows } = await pool.query('SELECT company_name FROM print_template WHERE id = 1');
    return rows[0]?.company_name || 'Fabrika Bakım';
  } catch (err) {
    return 'Fabrika Bakım';
  }
}

/**
 * Bir kural için alıcıları çözer. Kuralın kendi rol/e-posta listesi varsa o
 * kullanılır; yoksa genel hedef kitle (audience) kullanılır.
 */
async function resolveRecipients(settings, rule, channel = 'email', { useAudience = true } = {}) {
  const roles = Array.isArray(rule.roles) && rule.roles.length
    ? rule.roles
    : (useAudience ? settings.audience.roles : []);
  const emails = Array.isArray(rule.emails) && rule.emails.length
    ? rule.emails
    : (useAudience ? settings.audience.emails : []);
  const phones = Array.isArray(rule.phones) && rule.phones.length
    ? rule.phones
    : (useAudience ? settings.audience.phones : []);

  const map = new Map();
  if (roles.length) {
    const { rows } = await pool.query(
      `SELECT name, email, phone FROM users
        WHERE role = ANY($1::text[])
          AND ((email IS NOT NULL AND email <> '') OR (phone IS NOT NULL AND phone <> ''))`,
      [roles]
    );
    for (const row of rows) {
      const address = channel === 'email' ? normalizeEmail(row.email) : normalizePhone(row.phone);
      if (!address) continue;
      map.set(address.toLowerCase(), { address, name: row.name || '' });
    }
  }

  if (channel === 'email') {
    for (const email of emails) {
      if (!isEmail(email)) continue;
      if (!map.has(email.toLowerCase())) map.set(email.toLowerCase(), { address: email, name: '' });
    }
  } else {
    for (const phone of phones) {
      if (!phone) continue;
      if (!map.has(phone.toLowerCase())) map.set(phone.toLowerCase(), { address: phone, name: '' });
    }
  }

  return [...map.values()];
}

async function enqueue(entry) {
  const { rows } = await pool.query(
    `INSERT INTO notification_outbox
       (kind, channel, recipient, recipient_name, subject, body,
        entity_type, entity_id, dedupe_key, scheduled_at, max_attempts)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10, now()),$11)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      entry.kind,
      entry.channel || 'email',
      entry.recipient,
      entry.recipientName || null,
      entry.subject || '',
      entry.body || '',
      entry.entityType || null,
      entry.entityId || null,
      entry.dedupeKey || null,
      entry.scheduledAt || null,
      entry.maxAttempts || 3,
    ]
  );
  return rows[0]?.id || null;
}

/**
 * Tarama sonucu üretilen olayları alıcı başına kuyruğa yazar.
 * items: [{ kind, entityType, entityId, dedupeBase, vars }]
 */
async function enqueueItems(settings, items, { cache } = {}) {
  const recipientCache = cache || new Map();
  let created = 0;
  let skipped = 0;
  const byKind = {};

  for (const item of items) {
    const rule = settings.rules[item.ruleKey || item.kind];
    if (!rule) continue;
    const channel = item.channel || rule.channel || 'email';
    const cacheKey = `${item.ruleKey || item.kind}:${channel}:${JSON.stringify([rule.roles, rule.emails, rule.phones])}`;
    let recipients = recipientCache.get(cacheKey);
    if (!recipients) {
      recipients = await resolveRecipients(settings, rule, channel);
      recipientCache.set(cacheKey, recipients);
    }

    for (const recipient of recipients) {
      const rendered = renderTemplate(settings.templates[item.kind], {
        ...item.vars,
        recipientName: recipient.name || 'Yetkili',
      });
      const dedupeKey = `${item.dedupeBase}|${channel}|${recipient.address.toLowerCase()}`;
      const id = await enqueue({
        kind: item.kind,
        channel,
        recipient: recipient.address,
        recipientName: recipient.name,
        subject: rendered.subject,
        body: rendered.body,
        entityType: item.entityType,
        entityId: item.entityId,
        dedupeKey,
      });
      if (id) {
        created += 1;
        byKind[item.kind] = (byKind[item.kind] || 0) + 1;
      } else {
        skipped += 1;
      }
    }
  }

  return { created, skipped, byKind };
}

// ---- Vade taramaları -------------------------------------------------------

function withinWindow(due, today, daysBefore, includeOverdue) {
  if (!due) return null;
  const daysLeft = daysBetween(today, due);
  if (daysLeft > daysBefore) return null;
  if (daysLeft < 0 && !includeOverdue) return null;
  return daysLeft;
}

async function collectMaintenanceDue(settings, { daysBefore } = {}) {
  const rule = settings.rules.maintenanceDue;
  const windowDays = daysBefore !== undefined ? daysBefore : rule.daysBefore;
  const today = todayStr();
  const { rows } = await pool.query(
    `SELECT a.id, a.name, a.asset_code, a.location, a.last_maintenance_date, a.created_date,
            g.name AS group_name, g.period_days, g.weekend_work
       FROM assets a
       JOIN asset_groups g ON g.id = a.group_id
      WHERE a.status <> 'Pasif'
        AND g.period_days IS NOT NULL
        AND g.period_days > 0`
  );

  const items = [];
  for (const asset of rows) {
    const due = calcNextPlannedDate(
      asset.last_maintenance_date || asset.created_date || today,
      asset.period_days,
      asset.weekend_work
    );
    const daysLeft = withinWindow(due, today, windowDays, rule.includeOverdue !== false);
    if (daysLeft === null) continue;
    items.push({
      kind: 'maintenanceDue',
      ruleKey: 'maintenanceDue',
      entityType: 'asset',
      entityId: asset.id,
      dedupeBase: `maintenance-due:${asset.id}:${today}`,
      vars: {
        assetName: asset.name,
        assetCode: asset.asset_code || '—',
        groupName: asset.group_name || '—',
        location: asset.location || '—',
        dueDate: fmtDate(due),
        dueStatus: dueStatus(daysLeft),
        daysLeft,
      },
    });
  }
  return items;
}

async function collectCriticalStock(settings) {
  const today = todayStr();
  const { rows } = await pool.query(
    `SELECT id, name, qty, min_qty, unit
       FROM materials
      WHERE min_qty > 0 AND qty < min_qty
      ORDER BY (min_qty - qty) DESC`
  );
  return rows.map((m) => ({
    kind: 'criticalStock',
    ruleKey: 'criticalStock',
    entityType: 'material',
    entityId: m.id,
    dedupeBase: `critical-stock:${m.id}:${today}`,
    vars: {
      materialName: m.name,
      qty: fmtNumber(m.qty),
      minQty: fmtNumber(m.min_qty),
      shortage: fmtNumber(Number(m.min_qty) - Number(m.qty)),
      unit: m.unit || '',
    },
  }));
}

async function collectSpecialDue(kind, settings, { daysBefore } = {}) {
  const rule = settings.rules[kind];
  const windowDays = daysBefore !== undefined ? daysBefore : rule.daysBefore;
  const today = todayStr();

  const config = {
    inspectionDue: {
      enabled: 'g.inspection_enabled',
      period: 'g.inspection_period_days',
      baseline: 'g.inspection_baseline_date',
      last: 'a.last_inspection_date',
      label: 'Yasal muayene',
    },
    extMaintenanceDue: {
      enabled: 'g.ext_maint_enabled',
      period: 'g.ext_maint_period_days',
      baseline: 'g.ext_maint_baseline_date',
      last: 'a.last_ext_maint_date',
      label: 'Dış bakım',
    },
    calibrationDue: {
      enabled: 'g.calibration_enabled',
      period: 'g.calibration_period_days',
      baseline: 'g.calibration_baseline_date',
      last: 'a.last_calibration_date',
      label: 'Kalibrasyon',
    },
  }[kind];

  if (!config) return [];

  const { rows } = await pool.query(
    `SELECT a.id, a.name, a.asset_code, a.location, a.created_date,
            ${config.last} AS last_date,
            ${config.baseline} AS baseline_date,
            ${config.period} AS period_days,
            g.name AS group_name, g.weekend_work
       FROM assets a
       JOIN asset_groups g ON g.id = a.group_id
      WHERE a.status <> 'Pasif'
        AND ${config.enabled} = true
        AND ${config.period} IS NOT NULL
        AND ${config.period} > 0`
  );

  const items = [];
  for (const asset of rows) {
    const due = calcNextPlannedDate(
      asset.last_date || asset.baseline_date || asset.created_date || today,
      asset.period_days,
      asset.weekend_work
    );
    const daysLeft = withinWindow(due, today, windowDays, rule.includeOverdue !== false);
    if (daysLeft === null) continue;
    items.push({
      kind,
      ruleKey: kind,
      entityType: 'asset',
      entityId: asset.id,
      dedupeBase: `${kind}:${asset.id}:${today}`,
      vars: {
        assetName: asset.name,
        assetCode: asset.asset_code || '—',
        groupName: asset.group_name || '—',
        location: asset.location || '—',
        dueDate: fmtDate(due),
        dueStatus: dueStatus(daysLeft),
        daysLeft,
        dueType: config.label,
      },
    });
  }
  return items;
}

// ---- Tarama ---------------------------------------------------------------

async function runScan({ process = true, settings: provided } = {}) {
  const settings = provided || await getSettings();
  if (!settings.enabled) {
    return { disabled: true, created: 0, skipped: 0, byKind: {}, delivery: null };
  }

  const items = [];
  if (settings.rules.maintenanceDue.enabled) items.push(...await collectMaintenanceDue(settings));
  if (settings.rules.criticalStock.enabled) items.push(...await collectCriticalStock(settings));
  if (settings.rules.inspectionDue.enabled) items.push(...await collectSpecialDue('inspectionDue', settings));
  if (settings.rules.extMaintenanceDue.enabled) items.push(...await collectSpecialDue('extMaintenanceDue', settings));
  if (settings.rules.calibrationDue.enabled) items.push(...await collectSpecialDue('calibrationDue', settings));

  const queued = await enqueueItems(settings, items);
  await pool.query('UPDATE notification_settings SET last_scan_at = now() WHERE id = 1');

  const result = { disabled: false, ...queued, delivery: null };
  if (process) result.delivery = await processOutbox({ settings });
  return result;
}

// ---- Gönderim -------------------------------------------------------------

async function sendViaChannel(row, settings) {
  if (row.channel === 'email') {
    return sendEmail(settings.smtp, {
      to: row.recipient,
      subject: row.subject,
      text: row.body,
      companyName: await getCompanyName(),
    });
  }
  const config = settings.channels[row.channel];
  return sendWebhook(config, {
    to: row.recipient,
    subject: row.subject,
    text: row.body,
    kind: row.kind,
  });
}

async function processOutbox({ limit = 25, settings: provided } = {}) {
  const settings = provided || await getSettings();
  const { rows } = await pool.query(
    `SELECT * FROM notification_outbox
      WHERE status = 'Bekliyor' AND scheduled_at <= now() AND attempts < max_attempts
      ORDER BY scheduled_at ASC
      LIMIT $1`,
    [limit]
  );

  let sent = 0;
  let failed = 0;
  let retried = 0;

  for (const row of rows) {
    let result;
    try {
      result = await sendViaChannel(row, settings);
    } catch (err) {
      result = { ok: false, error: err.message || 'Gönderim hatası.' };
    }

    const attempts = row.attempts + 1;
    if (result.ok) {
      await pool.query(
        `UPDATE notification_outbox
            SET status = 'Gönderildi', attempts = $2, sent_at = now(), last_error = NULL
          WHERE id = $1`,
        [row.id, attempts]
      );
      sent += 1;
    } else if (attempts >= row.max_attempts) {
      await pool.query(
        `UPDATE notification_outbox
            SET status = 'Hata', attempts = $2, last_error = $3
          WHERE id = $1`,
        [row.id, attempts, String(result.error || '').slice(0, 1000)]
      );
      failed += 1;
    } else {
      const delayMinutes = Math.min(60, 5 * attempts);
      await pool.query(
        `UPDATE notification_outbox
            SET status = 'Bekliyor', attempts = $2, last_error = $3,
                scheduled_at = now() + ($4 || ' minutes')::interval
          WHERE id = $1`,
        [row.id, attempts, String(result.error || '').slice(0, 1000), String(delayMinutes)]
      );
      retried += 1;
    }
  }

  return { processed: rows.length, sent, failed, retried };
}

async function sendTestEmail(to) {
  const address = normalizeEmail(to);
  if (!address) {
    const err = new Error('Geçerli bir alıcı e-posta adresi girin.');
    err.status = 400;
    throw err;
  }
  const settings = await getSettings();
  if (!settings.smtp.host) {
    const err = new Error('SMTP sunucusu yapılandırılmadı. Önce ayarları kaydedin.');
    err.status = 400;
    throw err;
  }
  const result = await testEmail(settings.smtp, address, await getCompanyName());
  if (!result.ok) {
    const err = new Error(result.error || 'Test e-postası gönderilemedi.');
    err.status = 502;
    throw err;
  }
  return { sent: true, to: address };
}

// ---- Olay bildirimleri ----------------------------------------------------

async function notifyFaultAssigned(faultId) {
  const settings = await getSettings();
  if (!settings.enabled || !settings.rules.faultAssigned.enabled) return null;

  const { rows } = await pool.query(
    `SELECT f.id, f.tracking_no, f.title, f.priority, f.reported_date,
            f.asset_id, a.name AS asset_name, a.asset_code,
            u.id AS user_id, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
       FROM faults f
       JOIN assets a ON a.id = f.asset_id
       LEFT JOIN users u ON u.id = f.assigned_to
      WHERE f.id = $1`,
    [faultId]
  );
  const fault = rows[0];
  if (!fault || !fault.user_id) return null;

  const channel = settings.rules.faultAssigned.channel || 'email';
  const address = channel === 'email'
    ? normalizeEmail(fault.user_email)
    : normalizePhone(fault.user_phone);
  if (!address) return null; // Atanan kullanıcının iletişim bilgisi yok.

  const rendered = renderTemplate(settings.templates.faultAssigned, {
    recipientName: fault.user_name || 'Yetkili',
    trackingNo: fault.tracking_no || '—',
    title: fault.title || '—',
    assetName: fault.asset_name || '—',
    assetCode: fault.asset_code || '—',
    priority: fault.priority || '—',
    reportedDate: fmtDate(fault.reported_date),
  });

  return enqueue({
    kind: 'faultAssigned',
    channel,
    recipient: address,
    recipientName: fault.user_name,
    subject: rendered.subject,
    body: rendered.body,
    entityType: 'fault',
    entityId: fault.id,
    dedupeKey: `fault-assigned:${fault.id}:${fault.user_id}`,
  });
}

async function notifyWorkOrderAssigned(workOrderId) {
  const settings = await getSettings();
  if (!settings.enabled || !settings.rules.workOrderAssigned.enabled) return null;

  const { rows } = await pool.query(
    `SELECT wo.id, wo.tracking_no, wo.type, wo.priority, wo.planned_date, wo.due_date,
            a.name AS asset_name, a.asset_code,
            u.id AS user_id, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
       FROM work_orders wo
       JOIN assets a ON a.id = wo.asset_id
       LEFT JOIN users u ON u.id = wo.assigned_to
      WHERE wo.id = $1`,
    [workOrderId]
  );
  const wo = rows[0];
  if (!wo || !wo.user_id) return null;

  const channel = settings.rules.workOrderAssigned.channel || 'email';
  const address = channel === 'email'
    ? normalizeEmail(wo.user_email)
    : normalizePhone(wo.user_phone);
  if (!address) return null;

  const rendered = renderTemplate(settings.templates.workOrderAssigned, {
    recipientName: wo.user_name || 'Yetkili',
    trackingNo: wo.tracking_no || '—',
    assetName: wo.asset_name || '—',
    assetCode: wo.asset_code || '—',
    type: wo.type || '—',
    priority: wo.priority || '—',
    plannedDate: fmtDate(wo.planned_date),
    dueDate: fmtDate(wo.due_date),
  });

  return enqueue({
    kind: 'workOrderAssigned',
    channel,
    recipient: address,
    recipientName: wo.user_name,
    subject: rendered.subject,
    body: rendered.body,
    entityType: 'work_order',
    entityId: wo.id,
    dedupeKey: `work-order-assigned:${wo.id}:${wo.user_id}`,
  });
}

// ---- Özetler --------------------------------------------------------------

async function summaryCounts(from, to) {
  const [wo, woNow, faults, maint, stock] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'Tamamlandı'
           AND completed_at::date BETWEEN $1 AND $2)::int AS completed
       FROM work_orders`,
      [from, to]
    ),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('Planlandı','Atandı','Devam Ediyor'))::int AS open,
         COUNT(*) FILTER (WHERE status IN ('Planlandı','Atandı','Devam Ediyor')
           AND COALESCE(due_date, planned_date) < CURRENT_DATE)::int AS overdue
       FROM work_orders`
    ),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE reported_date BETWEEN $1 AND $2)::int AS opened,
         COUNT(*) FILTER (WHERE resolved_date BETWEEN $1 AND $2)::int AS resolved,
         COUNT(*) FILTER (WHERE status <> 'Tamamlandı')::int AS open
       FROM faults`,
      [from, to]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM maintenance_records WHERE start_date BETWEEN $1 AND $2`,
      [from, to]
    ),
    pool.query(`SELECT COUNT(*)::int AS count FROM materials WHERE min_qty > 0 AND qty < min_qty`),
  ]);

  return {
    openWorkOrders: Number(woNow.rows[0]?.open || 0),
    overdueWorkOrders: Number(woNow.rows[0]?.overdue || 0),
    completedWorkOrders: Number(wo.rows[0]?.completed || 0),
    newFaults: Number(faults.rows[0]?.opened || 0),
    resolvedFaults: Number(faults.rows[0]?.resolved || 0),
    openFaults: Number(faults.rows[0]?.open || 0),
    maintenanceRecords: Number(maint.rows[0]?.count || 0),
    criticalStock: Number(stock.rows[0]?.count || 0),
  };
}

async function sendSummary(type, { force = false } = {}) {
  const kind = type === 'weekly' ? 'weeklySummary' : 'dailySummary';
  const settings = await getSettings();
  if (!settings.enabled) {
    const err = new Error('Bildirimler kapalı. Önce bildirim ayarlarını etkinleştirin.');
    err.status = 400;
    throw err;
  }

  const today = todayStr();
  const from = type === 'weekly' ? addDays(today, -6) : today;
  const counts = await summaryCounts(from, today);

  const settingsForCounts = settings;
  const dueMaint = (await collectMaintenanceDue(settingsForCounts, { daysBefore: 7 })).length;
  const dueInsp = (await collectSpecialDue('inspectionDue', settingsForCounts, { daysBefore: 30 })).length;
  const dueCalib = (await collectSpecialDue('calibrationDue', settingsForCounts, { daysBefore: 30 })).length;

  const rule = { roles: ['Yönetici'], emails: settings.summary.recipients, phones: [] };
  const recipients = await resolveRecipients(settings, rule, 'email', { useAudience: false });
  if (!recipients.length) {
    const err = new Error('Özet için alıcı bulunamadı. Yönetici kullanıcılarına e-posta ekleyin veya alıcı listesi tanımlayın.');
    err.status = 400;
    throw err;
  }

  const vars = {
    date: fmtDate(today),
    fromDate: fmtDate(from),
    toDate: fmtDate(today),
    ...counts,
    dueMaintenance: dueMaint,
    dueInspections: dueInsp,
    dueCalibrations: dueCalib,
  };

  let created = 0;
  let skipped = 0;
  for (const recipient of recipients) {
    const rendered = renderTemplate(settings.templates[kind], {
      ...vars,
      recipientName: recipient.name || 'Yetkili',
    });
    const id = await enqueue({
      kind,
      channel: 'email',
      recipient: recipient.address,
      recipientName: recipient.name,
      subject: rendered.subject,
      body: rendered.body,
      dedupeKey: force ? null : `summary:${type}:${today}:${recipient.address.toLowerCase()}`,
    });
    if (id) created += 1;
    else skipped += 1;
  }

  const delivery = await processOutbox({ settings });
  return { type, recipients: recipients.length, created, skipped, delivery };
}

async function getNotificationStatus() {
  const settings = await getSettings();
  const { rows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'Bekliyor')::int AS pending,
       COUNT(*) FILTER (WHERE status = 'Hata')::int AS failed,
       COUNT(*) FILTER (WHERE status = 'Gönderildi' AND sent_at > now() - interval '24 hours')::int AS sent_24h,
       MAX(sent_at) AS last_sent_at
     FROM notification_outbox`
  );
  const row = rows[0] || {};
  return {
    enabled: settings.enabled,
    smtpConfigured: Boolean(settings.smtp.host && settings.smtp.fromEmail),
    smtpFromEnv: settings.smtpFromEnv,
    smsConfigured: Boolean(settings.channels.sms.webhookUrl),
    whatsappConfigured: Boolean(settings.channels.whatsapp.webhookUrl),
    pending: Number(row.pending || 0),
    failed: Number(row.failed || 0),
    sent24h: Number(row.sent_24h || 0),
    lastSentAt: row.last_sent_at || null,
    lastScanAt: settings.lastScanAt || null,
  };
}

module.exports = {
  CHANNEL_LABEL,
  fmtDate,
  renderTemplate,
  resolveRecipients,
  enqueue,
  runScan,
  processOutbox,
  sendTestEmail,
  notifyFaultAssigned,
  notifyWorkOrderAssigned,
  sendSummary,
  getNotificationStatus,
  // Testler ve raporlar için:
  collectMaintenanceDue,
  collectCriticalStock,
  collectSpecialDue,
};
