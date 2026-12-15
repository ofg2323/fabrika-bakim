// Denetim günlüğü saklama süresi (retention) zamanlayıcısı.
//
// AUDIT_RETENTION_DAYS ortam değişkeni ile belirtilen günden eski kayıtlar
// günde bir kez silinir. 0 veya geçersiz değer saklama süresini kapatır.
// Varsayılan: 365 gün.

const pool = require('../db/pool');

const DEFAULT_RETENTION_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

function resolveRetentionDays(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_RETENTION_DAYS;
  }
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

async function purgeExpiredAuditLogs(days) {
  if (!days || days <= 0) return 0;
  const { rowCount } = await pool.query(
    `DELETE FROM audit_logs
     WHERE created_at < now() - ($1::int * INTERVAL '1 day')`,
    [days]
  );
  return rowCount || 0;
}

function startAuditRetention() {
  if (process.env.NODE_ENV === 'test') return null;

  const days = resolveRetentionDays(process.env.AUDIT_RETENTION_DAYS);
  if (!days) {
    console.log('[Denetim] Saklama süresi kapalı; eski kayıtlar silinmeyecek.');
    return null;
  }

  let timer = null;
  let stopped = false;

  const run = async () => {
    try {
      const deleted = await purgeExpiredAuditLogs(days);
      if (deleted > 0) {
        console.log(`[Denetim] ${days} günden eski ${deleted} denetim kaydı silindi.`);
      }
    } catch (err) {
      console.error('[Denetim] Saklama temizliği hatası:', err.message);
    }
  };

  // Açılışta bir kez çalıştır, sonra günde bir tekrarla.
  run();
  timer = setInterval(run, DAY_MS);
  if (timer.unref) timer.unref();

  console.log(`[Denetim] Saklama süresi aktif: ${days} gün.`);

  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
  };
}

module.exports = {
  startAuditRetention,
  purgeExpiredAuditLogs,
  resolveRetentionDays,
};
