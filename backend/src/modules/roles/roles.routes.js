const express = require('express');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { isUuid } = require('../../utils/formatters');
const { logAudit, getClientIp } = require('../../utils/audit');
const {
  MODULES,
  PERMISSIONS,
  ALL_MODULE_KEYS,
  ALL_PERMISSION_KEYS,
  unknownKeys,
} = require('../../utils/rbac');

const router = express.Router();
router.use(requireAuth);

function toCamelRole(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
    modules: Array.isArray(row.modules) ? row.modules : [],
    isSystem: Boolean(row.is_system),
    ...(row.user_count !== undefined ? { userCount: Number(row.user_count) || 0 } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeRoleName(value) {
  return String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
}

function validateKeyList(value, allowedKeys, label) {
  if (!Array.isArray(value)) {
    return { error: `${label} bir dizi olmalıdır.` };
  }
  const unknown = unknownKeys(value, allowedKeys);
  if (unknown.length) {
    return { error: `Geçersiz ${label.toLowerCase()}: ${unknown.join(', ')}` };
  }
  const allowed = new Set(allowedKeys);
  const list = [...new Set(
    value
      .map((v) => String(v == null ? '' : v).trim())
      .filter((v) => allowed.has(v))
  )];
  return { list };
}

async function fetchRole(id, client = pool) {
  const { rows } = await client.query('SELECT * FROM roles WHERE id = $1', [id]);
  return rows[0] || null;
}

router.param('id', (req, res, next, id) => {
  if (!isUuid(id)) {
    return res.status(404).json({ error: 'Rol bulunamadı.' });
  }
  next();
});

// GET /api/roles — Rolleri listeler (tüm oturum açmış kullanıcılar)
router.get('/', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.*,
            (SELECT COUNT(*)::int FROM users u WHERE u.role = r.name) AS user_count
       FROM roles r
      ORDER BY r.created_at ASC, r.name ASC`
  );
  res.json(rows.map(toCamelRole));
});

// GET /api/roles/meta — Yetki ve modül kataloğu
router.get('/meta', async (req, res) => {
  res.json({
    modules: MODULES,
    permissions: PERMISSIONS,
  });
});

// POST /api/roles — Yeni özel rol
router.post('/', requirePermission('roles.manage'), async (req, res) => {
  const name = normalizeRoleName(req.body?.name);
  if (!name) return res.status(400).json({ error: 'Rol adı zorunludur.' });
  if (name.length > 60) return res.status(400).json({ error: 'Rol adı en fazla 60 karakter olabilir.' });

  const description = String(req.body?.description == null ? '' : req.body.description).trim().slice(0, 300);

  const permsCheck = validateKeyList(req.body?.permissions ?? [], ALL_PERMISSION_KEYS, 'Yetkiler');
  if (permsCheck.error) return res.status(400).json({ error: permsCheck.error });

  const modsCheck = validateKeyList(req.body?.modules ?? [], ALL_MODULE_KEYS, 'Modüller');
  if (modsCheck.error) return res.status(400).json({ error: modsCheck.error });

  const { rows: existing } = await pool.query('SELECT id FROM roles WHERE lower(name) = lower($1)', [name]);
  if (existing.length) {
    return res.status(400).json({ error: `"${name}" adlı bir rol zaten mevcut.` });
  }

  const { rows } = await pool.query(
    `INSERT INTO roles (name, description, permissions, modules, is_system)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, false)
     RETURNING *`,
    [name, description, JSON.stringify(permsCheck.list), JSON.stringify(modsCheck.list)]
  );
  const role = rows[0];

  await logAudit(pool, {
    userId: req.user.id,
    userName: req.user.name,
    action: 'CREATE',
    entityType: 'role',
    entityId: role.id,
    details: { name: role.name, permissions: role.permissions, modules: role.modules },
    ipAddress: getClientIp(req),
  });

  res.status(201).json(toCamelRole({ ...role, user_count: 0 }));
});

// PUT /api/roles/:id — Rol bilgileri, yetkileri ve modülleri güncellenir
router.put('/:id', requirePermission('roles.manage'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: locked } = await client.query('SELECT * FROM roles WHERE id = $1 FOR UPDATE', [req.params.id]);
    const current = locked[0];
    if (!current) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Rol bulunamadı.' });
    }

    let name = current.name;
    if (req.body?.name !== undefined) {
      const nextName = normalizeRoleName(req.body.name);
      if (!nextName) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Rol adı boş olamaz.' });
      }
      if (nextName.length > 60) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Rol adı en fazla 60 karakter olabilir.' });
      }
      if (current.is_system && nextName !== current.name) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Sistem rolünün adı değiştirilemez.' });
      }
      if (nextName !== current.name) {
        const { rows: duplicate } = await client.query(
          'SELECT id FROM roles WHERE lower(name) = lower($1) AND id <> $2',
          [nextName, req.params.id]
        );
        if (duplicate.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: `"${nextName}" adlı bir rol zaten mevcut.` });
        }
        name = nextName;
      }
    }

    const description = req.body?.description === undefined
      ? current.description
      : String(req.body.description == null ? '' : req.body.description).trim().slice(0, 300);

    let permissions = Array.isArray(current.permissions) ? current.permissions : [];
    if (req.body?.permissions !== undefined) {
      const permsCheck = validateKeyList(req.body.permissions, ALL_PERMISSION_KEYS, 'Yetkiler');
      if (permsCheck.error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: permsCheck.error });
      }
      permissions = permsCheck.list;
    }

    let modules = Array.isArray(current.modules) ? current.modules : [];
    if (req.body?.modules !== undefined) {
      const modsCheck = validateKeyList(req.body.modules, ALL_MODULE_KEYS, 'Modüller');
      if (modsCheck.error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: modsCheck.error });
      }
      modules = modsCheck.list;
    }

    const { rows } = await client.query(
      `UPDATE roles
          SET name = $1, description = $2, permissions = $3::jsonb, modules = $4::jsonb, updated_at = now()
        WHERE id = $5
        RETURNING *`,
      [name, description, JSON.stringify(permissions), JSON.stringify(modules), req.params.id]
    );

    // Sistemde rol yönetimi yetkisi olan en az bir kullanıcı kalmalıdır.
    const { rows: managers } = await client.query(
      `SELECT COUNT(*)::int AS count
         FROM users u
         JOIN roles r ON r.name = u.role
        WHERE r.permissions ? 'roles.manage'`
    );
    if (!managers[0] || managers[0].count === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'Sistemde rol yönetimi yetkisi olan en az bir kullanıcı kalmalıdır.',
      });
    }

    const { rows: countRows } = await client.query(
      'SELECT COUNT(*)::int AS count FROM users WHERE role = $1',
      [name]
    );
    await client.query('COMMIT');

    const role = rows[0];
    await logAudit(pool, {
      userId: req.user.id,
      userName: req.user.name,
      action: 'UPDATE',
      entityType: 'role',
      entityId: role.id,
      details: {
        previousName: current.name,
        name: role.name,
        permissions: role.permissions,
        modules: role.modules,
      },
      ipAddress: getClientIp(req),
    });

    res.json(toCamelRole({ ...role, user_count: countRows[0]?.count || 0 }));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// DELETE /api/roles/:id — Yalnızca sistem dışı ve kullanıcı atanmamış roller silinebilir
router.delete('/:id', requirePermission('roles.manage'), async (req, res) => {
  const current = await fetchRole(req.params.id);
  if (!current) return res.status(404).json({ error: 'Rol bulunamadı.' });
  if (current.is_system) {
    return res.status(400).json({ error: 'Sistem rolleri silinemez.' });
  }

  const { rows: assigned } = await pool.query(
    'SELECT COUNT(*)::int AS count FROM users WHERE role = $1',
    [current.name]
  );
  const userCount = assigned[0]?.count || 0;
  if (userCount > 0) {
    return res.status(400).json({
      error: `Bu rol ${userCount} kullanıcıya atanmış. Silmeden önce kullanıcıların rolünü değiştirin.`,
    });
  }

  await pool.query('DELETE FROM roles WHERE id = $1', [req.params.id]);

  await logAudit(pool, {
    userId: req.user.id,
    userName: req.user.name,
    action: 'DELETE',
    entityType: 'role',
    entityId: current.id,
    details: { name: current.name, permissions: current.permissions, modules: current.modules },
    ipAddress: getClientIp(req),
  });

  res.status(204).end();
});

module.exports = router;
