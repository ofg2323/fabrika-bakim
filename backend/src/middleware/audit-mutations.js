const { logAudit, getClientIp } = require('../utils/audit');

// Denetim kaydına yazılmaması gereken alanlar (şifre, token, dosya içeriği vb.)
const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'secret',
  'apikey',
  'api_key',
  'file',
  'content',
  'base64',
  'logostoragekey',
]);

const MAX_STRING = 180;
const MAX_KEYS = 20;
const MAX_DEPTH = 2;

function sanitizeValue(value, depth = 0) {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (Array.isArray(value)) {
    return { adet: value.length };
  }

  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) return '[nesne]';
    const out = {};
    const entries = Object.entries(value);
    for (const [key, val] of entries.slice(0, MAX_KEYS)) {
      if (SENSITIVE_KEYS.has(String(key).toLowerCase())) continue;
      out[key] = sanitizeValue(val, depth + 1);
    }
    if (entries.length > MAX_KEYS) out['…'] = `${entries.length - MAX_KEYS} alan daha`;
    return out;
  }

  return String(value);
}

function methodToAction(method) {
  if (method === 'POST') return 'CREATE';
  if (method === 'DELETE') return 'DELETE';
  return 'UPDATE';
}

/**
 * Router düzeyinde başarılı yazma işlemlerini denetim günlüğüne kaydeder.
 * Yalnızca kendi logAudit çağrısı olmayan modüllerde kullanılmalıdır, aksi
 * halde aynı işlem için iki kayıt oluşur.
 *
 * @param {string} entityType - Denetim kaydındaki kayıt türü (örn. 'supplier')
 * @param {object} [options]
 * @param {boolean} [options.skipSubResources] - Alt kaynak yollarını (ör. /:id/certificates) atla
 */
function auditMutations(entityType, options = {}) {
  return function auditMutationMiddleware(req, res, next) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    if (options.skipSubResources && req.params && req.params.certId !== undefined) return next();

    // Yanıt gövdesini kimlik tespiti için yakala; bellekte yalnızca istek süresince tutulur.
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      res.locals.auditResponseBody = body;
      return originalJson(body);
    };

    res.on('finish', () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;

      const body = res.locals.auditResponseBody;
      const entityId =
        req.params?.id ||
        body?.id ||
        body?.record?.id ||
        body?.data?.id ||
        null;

      const isSubResource = /\/[^/]+\/[^/]+$/.test(req.path) && req.path.split('/').length > 2;

      const details = {
        path: req.originalUrl.split('?')[0],
        method: req.method,
      };
      if (isSubResource) details.altKaynak = true;
      if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
        details.veri = sanitizeValue(req.body);
      }

      logAudit(null, {
        userId: req.user?.id || null,
        userName: req.user?.name || null,
        action: methodToAction(req.method),
        entityType: entityType || 'system',
        entityId,
        details,
        ipAddress: getClientIp(req),
      });
    });

    next();
  };
}

module.exports = {
  auditMutations,
  sanitizeValue,
};
