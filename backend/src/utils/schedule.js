// Bakım planlama tarihleri için ortak yardımcılar.
// Frontend'deki `calcNextPlannedDate` / `nextDueDate` mantığının sunucu karşılığıdır.
// Tüm tarihler `YYYY-MM-DD` biçiminde, yerel saat diliminde tutulur.

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toDateStr(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function todayStr() {
  return toDateStr(new Date());
}

function parseDateParts(value) {
  const base = String(value || '').slice(0, 10);
  const parts = base.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [y, m, d] = parts;
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  if (Number.isNaN(dt.getTime())) return null;
  return dt;
}

function adjustToBusinessDay(date, weekendWork) {
  if (weekendWork) return date;
  const wd = date.getDay();
  if (wd === 6) date.setDate(date.getDate() + 2); // Cumartesi -> Pazartesi
  else if (wd === 0) date.setDate(date.getDate() + 1); // Pazar -> Pazartesi
  return date;
}

function calcNextPlannedDate(rawDate, periodDays, weekendWork) {
  const base = parseDateParts(rawDate) || parseDateParts(todayStr());
  if (!base) return null;
  base.setDate(base.getDate() + Number(periodDays || 0));
  adjustToBusinessDay(base, !!weekendWork);
  return toDateStr(base);
}

// assets satırı + asset_groups satırı ile sıradaki bakım tarihini hesaplar.
// period_days 0 (veya geçersiz) ise bu grup için bakım planlanmaz -> null.
function computeNextDueDate(asset, group) {
  if (!asset || !group) return null;
  const periodDays = Number(group.period_days);
  if (!Number.isFinite(periodDays) || periodDays <= 0) return null;
  const raw = asset.last_maintenance_date || asset.created_date || todayStr();
  return calcNextPlannedDate(raw, periodDays, group.weekend_work);
}

function addDays(dateStr, days) {
  const dt = parseDateParts(dateStr);
  if (!dt) return null;
  dt.setDate(dt.getDate() + Number(days || 0));
  return toDateStr(dt);
}

// İki YYYY-MM-DD tarih arasındaki gün farkı (b - a).
function daysBetween(a, b) {
  const da = parseDateParts(a);
  const db = parseDateParts(b);
  if (!da || !db) return 0;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

module.exports = {
  todayStr,
  toDateStr,
  calcNextPlannedDate,
  computeNextDueDate,
  addDays,
  daysBetween,
};
