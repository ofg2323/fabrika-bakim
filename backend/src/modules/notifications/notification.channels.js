// Bildirim kanalları: SMTP e-posta ve genel HTTP webhook (SMS / WhatsApp).
//
// SMS ve WhatsApp için sağlayıcı bağımsız bir webhook kullanılır. Sağlayıcı
// (Netgsm, Twilio, İletimerkezi vb.) seçildiğinde arayüzdeki webhook adresine
// JSON POST gönderilir: { to, sender, subject, message, kind }.
'use strict';

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function textToHtml(text, companyName = 'Fabrika Bakım') {
  return `<!DOCTYPE html>
<html lang="tr"><body style="margin:0;padding:0;background:#f4f6f8;">
  <div style="max-width:620px;margin:24px auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;font-family:Segoe UI,Arial,sans-serif;color:#1f2937;">
    <div style="background:#0f766e;color:#ffffff;padding:14px 20px;font-size:15px;font-weight:700;">${escapeHtml(companyName)}</div>
    <div style="padding:20px;font-size:14px;line-height:1.6;white-space:pre-wrap;">${escapeHtml(text)}</div>
    <div style="padding:12px 20px;border-top:1px solid #e2e8f0;color:#6b7280;font-size:11px;">
      Bu mesaj Fabrika Bakım Yönetimi tarafından otomatik gönderilmiştir.
    </div>
  </div>
</body></html>`;
}

function getTransport(smtp) {
  let nodemailer;
  try {
    nodemailer = require('nodemailer');
  } catch (err) {
    return { error: 'nodemailer paketi kurulu değil. "npm install" çalıştırın.' };
  }

  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: Boolean(smtp.secure),
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
    tls: { rejectUnauthorized: smtp.rejectUnauthorized !== false },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
  return { transport };
}

function fromAddress(smtp) {
  const name = String(smtp.fromName || '').replace(/["\\]/g, '').trim();
  return name ? `"${name}" <${smtp.fromEmail}>` : smtp.fromEmail;
}

async function sendEmail(smtp, { to, subject, text, companyName }) {
  if (!smtp || !smtp.host) {
    return { ok: false, error: 'SMTP sunucusu yapılandırılmadı.' };
  }
  if (!smtp.fromEmail) {
    return { ok: false, error: 'Gönderen e-posta adresi tanımlı değil.' };
  }

  const { transport, error } = getTransport(smtp);
  if (error) return { ok: false, error };

  try {
    const info = await transport.sendMail({
      from: fromAddress(smtp),
      to,
      subject: subject || '(konu yok)',
      text: text || '',
      html: textToHtml(text || '', companyName || smtp.fromName || 'Fabrika Bakım'),
    });
    return { ok: true, messageId: info.messageId || null };
  } catch (err) {
    return { ok: false, error: err.message || 'E-posta gönderilemedi.' };
  } finally {
    try { transport.close(); } catch (err) { /* yoksay */ }
  }
}

async function testEmail(smtp, to, companyName) {
  if (!smtp || !smtp.host) {
    return { ok: false, error: 'SMTP sunucusu yapılandırılmadı. Önce sunucu bilgilerini kaydedin.' };
  }
  const { transport, error } = getTransport(smtp);
  if (error) return { ok: false, error };

  try {
    await transport.verify();
    return await sendEmail(smtp, {
      to,
      subject: 'Fabrika Bakım — SMTP testi',
      text: `SMTP bağlantısı başarılı.\n\nBu test mesajı ${new Date().toLocaleString('tr-TR')} tarihinde gönderildi.`,
      companyName,
    });
  } catch (err) {
    return { ok: false, error: err.message || 'SMTP bağlantısı doğrulanamadı.' };
  } finally {
    try { transport.close(); } catch (err) { /* yoksay */ }
  }
}

async function sendWebhook(config, { to, subject, text, kind, sender }) {
  if (!config || !config.webhookUrl) {
    return { ok: false, error: 'Webhook adresi yapılandırılmadı.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(config.webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
      },
      body: JSON.stringify({
        to,
        sender: sender || config.sender || '',
        subject: subject || '',
        message: text || '',
        kind: kind || '',
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `Webhook ${res.status} döndü${body ? `: ${body.slice(0, 200)}` : ''}` };
    }
    return { ok: true };
  } catch (err) {
    const message = err.name === 'AbortError' ? 'Webhook isteği zaman aşımına uğradı.' : err.message;
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  sendEmail,
  testEmail,
  sendWebhook,
  textToHtml,
  escapeHtml,
};
