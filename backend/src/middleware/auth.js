const jwt = require('jsonwebtoken');
const pool = require('../db/pool');

function parseCookie(cookieHeader, name) {
  if (!cookieHeader) return null;
  const match = cookieHeader.split(';').map(s => s.trim()).find(s => s.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split('=')[1]) : null;
}

// İstekte geçerli bir JWT olup olmadığını kontrol eder; kullanıcının güncel
// rolünü, izinlerini ve görünür modüllerini veritabanından yükleyip req.user'a ekler.
async function requireAuth(req, res, next) {
  let token = null;
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    token = header.slice(7).trim();
  } else if (req.headers.cookie) {
    token = parseCookie(req.headers.cookie, 'cmms_token') || parseCookie(req.headers.cookie, 'token');
  }

  // URL query parametresinden token kabulü (özellikle PDF/resim görüntüleme için)
  if (!token && req.query && req.query.token) {
    token = String(req.query.token).trim();
  }

  if (!token) {
    console.warn(`[AUTH 401] Token bulunamadı: ${req.method} ${req.originalUrl}`);
    return res.status(401).json({ error: 'Oturum bulunamadı.' });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) return res.status(500).json({ error: 'Sunucu güvenlik yapılandırma hatası.' });

  let payload;
  try {
    payload = jwt.verify(token, secret);
  } catch (e) {
    console.warn(`[AUTH 401] Token doğrulanamadı (${e.name}: ${e.message}): ${req.method} ${req.originalUrl}`);
    return res.status(401).json({ error: 'Oturum geçersiz veya süresi dolmuş.' });
  }

  if (!payload || !payload.id) {
    return res.status(401).json({ error: 'Oturum geçersiz.' });
  }

  try {
    // Kullanıcı rolü ve izinleri her istekte güncel tutulur; böylece rol
    // düzenlemeleri ve kullanıcı rol değişiklikleri yeniden giriş beklemeden
    // uygulanır, silinen kullanıcıların token'ları geçersiz olur.
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.role,
              r.permissions AS role_permissions,
              r.modules AS role_modules,
              (r.id IS NOT NULL) AS role_exists
         FROM users u
         LEFT JOIN roles r ON r.name = u.role
        WHERE u.id = $1`,
      [payload.id]
    );
    const row = rows[0];
    if (!row) {
      return res.status(401).json({ error: 'Kullanıcı bulunamadı veya silinmiş.' });
    }

    req.user = {
      id: row.id,
      name: row.name,
      role: row.role,
      permissions: Array.isArray(row.role_permissions) ? row.role_permissions : [],
      modules: Array.isArray(row.role_modules) ? row.role_modules : [],
      roleExists: Boolean(row.role_exists),
    };
    next();
  } catch (err) {
    next(err);
  }
}

function userHasPermission(user, permission) {
  if (!user) return false;
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  return perms.includes(permission);
}

// Yetki anahtarlarından en az birine sahip olmayı gerektirir.
function requirePermission(...permissions) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Oturum bulunamadı.' });
    const granted = Array.isArray(req.user.permissions) ? req.user.permissions : [];
    if (!permissions.some((p) => granted.includes(p))) {
      return res.status(403).json({ error: 'Bu işlem için yetkiniz yok.' });
    }
    next();
  };
}

// Geriye dönük uyumluluk için rol adına göre kontrol.
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Oturum bulunamadı.' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Bu işlem için yetkiniz yok.' });
    }
    next();
  };
}

module.exports = {
  requireAuth,
  requirePermission,
  requireRole,
  userHasPermission,
  parseCookie,
};
