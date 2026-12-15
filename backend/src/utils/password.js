// Şifre politikası yardımcıları.
// Amaç: zayıf/çok kısa şifreleri ve bcrypt'in 72 bayttan sonrasını sessizce
// kırpmasından kaynaklanan güvenlik kaybını engellemek.

const MIN_LENGTH = 8;
// bcryptjs 72 bayttan uzun girdileri sessizce kırpar; sınırı açıkça uyguluyoruz.
const MAX_BYTES = 72;

const WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'passw0rd',
  'qwerty123',
  'qwertyui',
  'sifre123',
  'şifre123',
  'parola123',
  'admin123',
  'yonetici123',
  'yönetici123',
  'fabrika123',
  'bakim123',
  'bakım123',
]);

/**
 * Şifre politikasını uygular.
 * @param {string} password - Düz metin şifre
 * @param {object} [options]
 * @param {string} [options.userName] - Şifrenin kullanıcı adını içermesi engellenir
 * @returns {{ok: boolean, error?: string}}
 */
function validatePassword(password, options = {}) {
  const value = password == null ? '' : String(password);

  if (!value) {
    return { ok: false, error: 'Şifre zorunludur.' };
  }

  if (value.length < MIN_LENGTH) {
    return { ok: false, error: `Şifre en az ${MIN_LENGTH} karakter olmalıdır.` };
  }

  if (Buffer.byteLength(value, 'utf8') > MAX_BYTES) {
    return { ok: false, error: `Şifre en fazla ${MAX_BYTES} bayt (yaklaşık ${MAX_BYTES} karakter) olabilir.` };
  }

  // Boşluk ve kontrol karakterleri kullanıcı deneyimini bozar; baş/son boşluk da hata kaynağıdır.
  if (value.trim() !== value) {
    return { ok: false, error: 'Şifrenin başında veya sonunda boşluk olmamalıdır.' };
  }

  const lower = value.toLocaleLowerCase('tr-TR');
  if (!/[a-zçğıöşü]/i.test(value)) {
    return { ok: false, error: 'Şifre en az bir harf içermelidir.' };
  }

  if (!/[0-9]/.test(value)) {
    return { ok: false, error: 'Şifre en az bir rakam içermelidir.' };
  }

  if (WEAK_PASSWORDS.has(lower)) {
    return { ok: false, error: 'Bu şifre çok yaygın ve tahmin edilmesi kolay. Lütfen farklı bir şifre seçin.' };
  }

  if (/^(.)\1+$/.test(value)) {
    return { ok: false, error: 'Şifre aynı karakterin tekrarından oluşamaz.' };
  }

  const userName = String(options.userName || '').trim().toLocaleLowerCase('tr-TR');
  if (userName.length >= 3 && lower.includes(userName)) {
    return { ok: false, error: 'Şifre kullanıcı adını içermemelidir.' };
  }

  return { ok: true };
}

module.exports = {
  MIN_LENGTH,
  MAX_BYTES,
  validatePassword,
};
