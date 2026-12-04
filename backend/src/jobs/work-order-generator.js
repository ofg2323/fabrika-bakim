// Günlük otomatik iş emri üretimi.
// Sunucu açıldığında bir kez planlanır; her gün belirlenen saatte vadesi
// yaklaşan/geçmiş varlıklar için iş emri açar.
'use strict';

const { generateDueWorkOrders } = require('../modules/work-orders/work-orders.service');

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function msUntilNextRun(hour, minute) {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

function startWorkOrderGenerator() {
  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_WO_CRON === '1') {
    return null;
  }

  const hour = clampInt(process.env.WO_CRON_HOUR, 0, 23, 3);
  const minute = clampInt(process.env.WO_CRON_MINUTE, 0, 59, 0);
  const horizonDays = clampInt(process.env.WO_GENERATE_HORIZON_DAYS, 0, 365, 7);

  let timer = null;
  let stopped = false;

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        const result = await generateDueWorkOrders({ horizonDays, userName: 'Sistem' });
        console.log(
          `[İş Emri] Otomatik üretim: ${result.created} oluşturuldu, ${result.skipped} atlandı ` +
            `(ufuk: ${result.horizonDays} gün).`
        );
      } catch (err) {
        console.error('[İş Emri] Otomatik üretim hatası:', err.message);
      }
      scheduleNext();
    }, msUntilNextRun(hour, minute));
    if (timer.unref) timer.unref();
  };

  scheduleNext();
  console.log(
    `[İş Emri] Günlük otomatik üretim aktif: her gün ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ` +
      `(ufuk: ${horizonDays} gün).`
  );

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

module.exports = { startWorkOrderGenerator, msUntilNextRun };
