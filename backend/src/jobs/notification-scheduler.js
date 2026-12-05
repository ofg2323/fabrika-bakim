// Bildirim zamanlayıcısı.
//
// Sunucu açıldığında bir kez başlar ve her dakika:
//   1) gönderim kuyruğunu işler,
//   2) günlük kural taramasını (bakım/stok/muayene/kalibrasyon) çalıştırır,
//   3) yapılandırıldıysa günlük/haftalık özet e-postasını gönderir.
//
// Test ortamında ve DISABLE_NOTIFICATION_CRON=1 iken kapalıdır.
'use strict';

const { getSettings } = require('../modules/notifications/notification.config');
const { runScan, processOutbox, sendSummary } = require('../modules/notifications/notification.service');
const { todayStr } = require('../utils/schedule');

function pad2(n) {
  return String(n).padStart(2, '0');
}

function timeNow(date = new Date()) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function isoDay(date = new Date()) {
  const day = date.getDay();
  return day === 0 ? 7 : day; // 1 = Pazartesi ... 7 = Pazar
}

function startNotificationScheduler() {
  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_NOTIFICATION_CRON === '1') {
    return null;
  }

  let timer = null;
  let running = false;
  let stopped = false;
  let lastScanDate = null;
  let lastDailyDate = null;
  let lastWeeklyDate = null;

  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const settings = await getSettings();
      if (!settings.enabled) return;

      await processOutbox({ settings, limit: 25 });

      const now = new Date();
      const today = todayStr();
      const currentTime = timeNow(now);

      if (currentTime >= settings.scanTime && lastScanDate !== today) {
        lastScanDate = today;
        const result = await runScan({ process: false, settings });
        if (!result.disabled) {
          console.log(`[Bildirim] Tarama: ${result.created} yeni, ${result.skipped} mükerrer.`);
        }
      }

      if (settings.summary.dailyEnabled && currentTime >= settings.summary.dailyTime && lastDailyDate !== today) {
        lastDailyDate = today;
        const result = await sendSummary('daily');
        console.log(`[Bildirim] Günlük özet: ${result.delivery.sent} gönderildi, ${result.delivery.failed} hata.`);
      }

      if (
        settings.summary.weeklyEnabled &&
        isoDay(now) === settings.summary.weeklyDay &&
        currentTime >= settings.summary.weeklyTime &&
        lastWeeklyDate !== today
      ) {
        lastWeeklyDate = today;
        const result = await sendSummary('weekly');
        console.log(`[Bildirim] Haftalık özet: ${result.delivery.sent} gönderildi, ${result.delivery.failed} hata.`);
      }
    } catch (err) {
      console.error('[Bildirim] Zamanlayıcı hatası:', err.message);
    } finally {
      running = false;
    }
  };

  tick();
  timer = setInterval(tick, 60 * 1000);
  timer.unref?.();
  console.log('[Bildirim] Zamanlayıcı aktif (her dakika kuyruk; günlük tarama ve özetler ayarlara göre).');

  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
  };
}

module.exports = { startNotificationScheduler, timeNow, isoDay };
