const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const pool = require('../../db/pool');
const { UPLOAD_DIR } = require('../../middleware/upload');
const { logAudit } = require('../../utils/audit');

const BACKEND_DIR = path.resolve(__dirname, '../../..');
const DEFAULT_BACKUP_DIR = path.join(BACKEND_DIR, 'backups');
const BACKUP_NAME = /^fabrika-(db|uploads)-[0-9]{8}-[0-9]{6}\.(dump|tar\.gz)$/;

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeSettings(raw = {}) {
  return {
    enabled: Boolean(raw.enabled),
    path: raw.path || DEFAULT_BACKUP_DIR,
    schedule: /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.schedule) ? raw.schedule : '02:00',
    retentionDays: clampInt(raw.retentionDays, 1, 365, 30),
    retentionCount: clampInt(raw.retentionCount, 1, 100, 10),
    includeUploads: raw.includeUploads !== false,
    lastRunAt: raw.lastRunAt || null,
    lastStatus: raw.lastStatus || null,
    lastError: raw.lastError || null,
    lastFiles: Array.isArray(raw.lastFiles) ? raw.lastFiles : [],
  };
}

async function getSettings() {
  let { rows } = await pool.query('SELECT backup_settings FROM print_template WHERE id = 1');
  if (!rows[0]) {
    await pool.query('INSERT INTO print_template (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
    ({ rows } = await pool.query('SELECT backup_settings FROM print_template WHERE id = 1'));
  }
  return normalizeSettings(rows[0].backup_settings || {});
}

async function saveSettings(settings) {
  await pool.query(
    'UPDATE print_template SET backup_settings = $1::jsonb WHERE id = 1',
    [JSON.stringify(settings)]
  );
}

function validateBackupPath(inputPath) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new Error('Lütfen geçerli bir yedek klasörü yolu girin.');
  }
  const trimmed = inputPath.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new Error('Yedek klasörü için mutlak bir yol girin (örneğin D:\\Yedekler veya /var/backups/fabrika).');
  }
  const resolved = path.resolve(trimmed);
  const uploadsRoot = path.resolve(UPLOAD_DIR);
  if (resolved === uploadsRoot || resolved.startsWith(uploadsRoot + path.sep)) {
    throw new Error('Yedekler uploads klasörüne yazılamaz. Farklı bir klasör seçin.');
  }
  if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
    throw new Error('Girilen yol bir klasör değil.');
  }
  try {
    fs.mkdirSync(resolved, { recursive: true });
  } catch (err) {
    throw new Error(`Yedek klasörü oluşturulamadı (${resolved}): ${err.message}`);
  }
  return resolved;
}

/**
 * Ayarlarda kayıtlı yedek klasörünü çözer. Klasör oluşturulamıyorsa (örneğin
 * proje başka bir bilgisayara taşındığı için yol eski kullanıcıyı gösteriyorsa,
 * disk bağlı değilse veya yetki yoksa) varsayılan klasöre geçer ve ayarı
 * kalıcı olarak düzeltir. Böylece "Şimdi Yedek Al" anlaşılmaz bir 500 hatası
 * yerine her zaman yazılabilir bir hedefe yedek alır.
 */
async function resolveBackupDir(settings = {}) {
  const configured = settings.path || DEFAULT_BACKUP_DIR;
  try {
    return validateBackupPath(configured);
  } catch (err) {
    if (path.resolve(configured) === path.resolve(DEFAULT_BACKUP_DIR)) throw err;
    console.warn(`[Yedek] "${configured}" kullanılamıyor: ${err.message}`);
    const dir = validateBackupPath(DEFAULT_BACKUP_DIR);
    console.warn(`[Yedek] Varsayılan klasöre geçildi: ${dir}`);
    if (settings.path !== dir) {
      await saveSettings({ ...settings, path: dir });
    }
    return dir;
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function runCommand(command, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => reject(new Error(`${command} çalıştırılamadı: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `${command} ${code} koduyla sonlandı.`));
    });
  });
}

function pgDumpCommand() {
  if (process.env.PG_DUMP_PATH) return process.env.PG_DUMP_PATH;
  if (process.platform !== 'win32') return 'pg_dump';

  const candidates = [];
  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  for (const version of [18, 17, 16, 15, 14]) {
    candidates.push(path.join(programFiles, `PostgreSQL\\${version}\\bin\\pg_dump.exe`));
  }
  return candidates.find((p) => fs.existsSync(p)) || 'pg_dump';
}

function dbDumpArgs(dest) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL tanımlı değil; veritabanı yedeği alınamaz.');
  const parsed = new URL(url);
  return {
    args: [
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--host', parsed.hostname,
      '--port', parsed.port || '5432',
      '--username', decodeURIComponent(parsed.username),
      '--dbname', decodeURIComponent(parsed.pathname.replace(/^\//, '')),
      '--file', dest,
    ],
    env: parsed.password ? { PGPASSWORD: decodeURIComponent(parsed.password) } : {},
  };
}

function pgRestoreCommand() {
  if (process.env.PG_RESTORE_PATH) return process.env.PG_RESTORE_PATH;
  if (process.platform !== 'win32') return 'pg_restore';

  const candidates = [];
  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  for (const version of [18, 17, 16, 15, 14]) {
    candidates.push(path.join(programFiles, `PostgreSQL\\${version}\\bin\\pg_restore.exe`));
  }
  return candidates.find((p) => fs.existsSync(p)) || 'pg_restore';
}

function dbRestoreArgs(file) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL tanımlı değil; veritabanı geri yüklenemez.');
  const parsed = new URL(url);
  return {
    args: [
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      '--host', parsed.hostname,
      '--port', parsed.port || '5432',
      '--username', decodeURIComponent(parsed.username),
      '--dbname', decodeURIComponent(parsed.pathname.replace(/^\//, '')),
      path.resolve(file),
    ],
    env: parsed.password ? { PGPASSWORD: decodeURIComponent(parsed.password) } : {},
  };
}

function runCommandOutput(command, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => reject(new Error(`${command} çalıştırılamadı: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `${command} ${code} koduyla sonlandı.`));
    });
  });
}

function listBackupFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => BACKUP_NAME.test(name))
    .map((name) => {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      return {
        name,
        type: name.startsWith('fabrika-db-') ? 'Veritabanı' : 'Yüklenen dosyalar',
        size: stat.size,
        sizeLabel: formatSize(stat.size),
        createdAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function cleanupOldBackups(dir, settings) {
  const files = listBackupFiles(dir);
  const limit = Date.now() - settings.retentionDays * 24 * 60 * 60 * 1000;
  const removed = [];

  files.forEach((file, index) => {
    const full = path.join(dir, file.name);
    const tooOld = new Date(file.createdAt).getTime() < limit;
    const tooMany = index >= settings.retentionCount;
    if (!tooOld && !tooMany) return;
    try {
      fs.unlinkSync(full);
      removed.push(file.name);
    } catch (err) {
      console.error('Eski yedek silinemedi:', file.name, err.message);
    }
  });
  return removed;
}

let isRunning = false;
let isRestoring = false;

async function createBackup(user = null, ipAddress = null, options = {}) {
  if (isRunning || (!options.ignoreLock && isRestoring)) {
    throw new Error('Başka bir yedekleme veya geri yükleme işlemi zaten çalışıyor.');
  }
  isRunning = true;

  let settings = null;
  const startedAt = new Date().toISOString();

  try {
    settings = await getSettings();
    const dir = await resolveBackupDir(settings);
    settings = await getSettings();
    const ts = stamp();
    const files = [];

    const dbFile = path.join(dir, `fabrika-db-${ts}.dump`);
    const { args, env } = dbDumpArgs(dbFile);
    await runCommand(pgDumpCommand(), args, env);
    files.push({
      name: path.basename(dbFile),
      type: 'Veritabanı',
      size: fs.statSync(dbFile).size,
      sizeLabel: formatSize(fs.statSync(dbFile).size),
      createdAt: new Date().toISOString(),
    });

    if (settings.includeUploads) {
      const uploadsFile = path.join(dir, `fabrika-uploads-${ts}.tar.gz`);
      await runCommand('tar', ['-czf', uploadsFile, '-C', BACKEND_DIR, 'uploads']);
      const stat = fs.statSync(uploadsFile);
      files.push({
        name: path.basename(uploadsFile),
        type: 'Yüklenen dosyalar',
        size: stat.size,
        sizeLabel: formatSize(stat.size),
        createdAt: new Date().toISOString(),
      });
    }

    const removed = options.skipCleanup ? [] : cleanupOldBackups(dir, settings);
    settings = {
      ...settings,
      lastRunAt: new Date().toISOString(),
      lastStatus: 'success',
      lastError: null,
      lastFiles: files.map((f) => f.name),
    };
    await saveSettings(settings);
    await logAudit(pool, {
      userId: user?.id,
      userName: user?.name,
      action: 'BACKUP_CREATED',
      entityType: 'backup',
      details: { files: files.map((f) => f.name), path: dir, removed },
      ipAddress,
    });

    return { ok: true, startedAt, finishedAt: settings.lastRunAt, path: dir, files, removed };
  } catch (err) {
    if (settings) {
      settings = {
        ...settings,
        lastRunAt: new Date().toISOString(),
        lastStatus: 'error',
        lastError: err.message,
        lastFiles: [],
      };
      try { await saveSettings(settings); } catch (saveErr) {
        console.error('Yedek hata durumu kaydedilemedi:', saveErr.message);
      }
    }
    await logAudit(pool, {
      userId: user?.id,
      userName: user?.name,
      action: 'BACKUP_FAILED',
      entityType: 'backup',
      details: { error: err.message },
      ipAddress,
    });
    throw err;
  } finally {
    isRunning = false;
  }
}

async function listBackups() {
  let settings = await getSettings();
  const dir = await resolveBackupDir(settings);
  settings = await getSettings();
  return {
    path: dir,
    backups: fs.existsSync(dir) ? listBackupFiles(dir) : [],
    settings,
  };
}

function assertBackupName(name) {
  const safe = path.basename(String(name || ''));
  if (!BACKUP_NAME.test(safe) || safe !== String(name)) {
    throw new Error('Geçersiz yedek dosyası adı.');
  }
  return safe;
}

async function backupFilePath(name) {
  const settings = await getSettings();
  const dir = await resolveBackupDir(settings);
  const safe = assertBackupName(name);
  const full = path.join(dir, safe);
  if (!fs.existsSync(full)) throw new Error('Yedek dosyası bulunamadı.');
  return full;
}

// pg_dump custom format dosyası 'PGDMP' ile başlar. Rastgele bir dosyanın
// geri yüklemeye çalışılmasını erken aşamada engeller.
function validateDumpFile(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error('Yedek dosyası bulunamadı.');
  }
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(5);
    const read = fs.readSync(fd, header, 0, 5, 0);
    if (read !== 5 || header.toString('ascii') !== 'PGDMP') {
      throw new Error('Geçersiz yedek dosyası. Bu uygulamanın aldığı .dump yedeklerinden birini seçin.');
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function validateUploadsArchive(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error('Yüklenen dosyalar yedeği bulunamadı.');
  }
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(2);
    if (fs.readSync(fd, header, 0, 2, 0) !== 2 || header[0] !== 0x1f || header[1] !== 0x8b) {
      throw new Error('Geçersiz arşiv. .tar.gz biçiminde bir yedek seçin.');
    }
  } finally {
    fs.closeSync(fd);
  }

  const listing = await runCommandOutput('tar', ['-tzf', path.resolve(file)]);
  const entries = listing.split(/\r?\n/).filter(Boolean);
  if (!entries.some((e) => e === 'uploads' || e === 'uploads/' || e.startsWith('uploads/'))) {
    throw new Error('Geçersiz arşiv: uploads klasörü bulunamadı.');
  }
  for (const raw of entries) {
    const entry = raw.replace(/\\/g, '/');
    if (entry.startsWith('/') || /^[A-Za-z]:/.test(entry) || /(^|\/)\.\.(\/|$)/.test(entry)) {
      throw new Error('Güvenlik ihlali: arşivde geçersiz bir dosya yolu bulundu.');
    }
    if (entry !== 'uploads' && entry !== 'uploads/' && !entry.startsWith('uploads/')) {
      throw new Error('Güvenlik ihlali: arşiv uploads klasörü dışında dosya içeriyor.');
    }
  }
}

/**
 * Veritabanını ve (isteğe bağlı) yüklenen dosyaları bir yedekten geri yükler.
 * Geri yüklemeden önce mevcut durum otomatik olarak yedeklenir; böylece işlem
 * tersine çevrilebilir. Paralel yedekleme/geri yükleme engellenir.
 */
async function restoreBackup({ dumpPath, uploadsPath = null, tempFiles = [] } = {}, user = null, ipAddress = null) {
  if (isRestoring || isRunning) {
    throw new Error('Başka bir yedekleme veya geri yükleme işlemi zaten çalışıyor.');
  }
  isRestoring = true;

  try {
    validateDumpFile(path.resolve(dumpPath));
    if (uploadsPath) await validateUploadsArchive(path.resolve(uploadsPath));

    // Önce mevcut durumu kurtarılabilir bir yedek olarak sakla.
    const safety = await createBackup(user, ipAddress, { skipCleanup: true, ignoreLock: true });

    const { args, env } = dbRestoreArgs(dumpPath);
    await runCommand(pgRestoreCommand(), args, env);

    // Arşiv yedeğin alındığı andaki dosyaları geri getirir; sonradan eklenen
    // dosyalar silinmez (DB onlara zaten işaret etmiyor olur).
    if (uploadsPath) {
      await runCommand('tar', ['-xzf', path.resolve(uploadsPath), '-C', BACKEND_DIR]);
    }

    const result = {
      ok: true,
      restoredAt: new Date().toISOString(),
      dump: path.basename(dumpPath),
      uploads: uploadsPath ? path.basename(uploadsPath) : null,
      safetyBackup: safety.files.map((f) => f.name),
    };
    await logAudit(pool, {
      userId: user?.id,
      userName: user?.name,
      action: 'BACKUP_RESTORED',
      entityType: 'backup',
      entityId: result.dump,
      details: result,
      ipAddress,
    });
    return result;
  } catch (err) {
    try {
      await logAudit(pool, {
        userId: user?.id,
        userName: user?.name,
        action: 'BACKUP_RESTORE_FAILED',
        entityType: 'backup',
        details: { error: err.message, dump: path.basename(dumpPath || '') },
        ipAddress,
      });
    } catch (auditErr) {
      console.error('Geri yükleme denetim kaydı yazılamadı:', auditErr.message);
    }
    throw err;
  } finally {
    isRestoring = false;
    for (const file of tempFiles) {
      try { fs.unlinkSync(file); } catch (err) { /* zaten silinmiş olabilir */ }
    }
  }
}

let schedulerTimer = null;

function startScheduler() {
  if (process.env.NODE_ENV === 'test' || schedulerTimer) return;

  schedulerTimer = setInterval(async () => {
    try {
      const settings = await getSettings();
      if (!settings.enabled || isRunning || isRestoring) return;

      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const currentTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      if (currentTime < settings.schedule) return;

      const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      // lastRunAt UTC ISO olarak saklanır; gün karşılaştırması yerel saatle
      // yapılmalıdır. Aksi halde gece 02:00'de alınan yedek (UTC'de önceki gün)
      // her dakika yeniden alınırdı.
      const lastRun = settings.lastRunAt ? new Date(settings.lastRunAt) : null;
      const lastRunDay = lastRun && !Number.isNaN(lastRun.getTime())
        ? `${lastRun.getFullYear()}-${pad(lastRun.getMonth() + 1)}-${pad(lastRun.getDate())}`
        : null;
      if (lastRunDay === today) return;

      console.log(`Otomatik yedekleme başlatılıyor (${settings.schedule})...`);
      await createBackup();
      console.log('Otomatik yedekleme tamamlandı.');
    } catch (err) {
      console.error('Otomatik yedekleme hatası:', err.message);
    }
  }, 60 * 1000);

  schedulerTimer.unref?.();
}

module.exports = {
  DEFAULT_BACKUP_DIR,
  getSettings,
  saveSettings,
  normalizeSettings,
  validateBackupPath,
  resolveBackupDir,
  createBackup,
  restoreBackup,
  validateDumpFile,
  validateUploadsArchive,
  listBackups,
  backupFilePath,
  assertBackupName,
  startScheduler,
};
