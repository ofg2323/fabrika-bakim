const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../../db/pool');
const { requireAuth, requirePermission, userHasPermission } = require('../../middleware/auth');
const { isUuid } = require('../../utils/formatters');
const { logAudit, getClientIp } = require('../../utils/audit');
const { validatePassword } = require('../../utils/password');

const router = express.Router();
router.use(requireAuth);

function normalizeEmail(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  if (!s) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return false;
  return s;
}

function normalizePhone(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return null;
  if (!/^[+0-9 ()-]{7,32}$/.test(s)) return false;
  return s;
}

async function validRoleNames(client = pool) {
  const { rows } = await client.query('SELECT name FROM roles ORDER BY name ASC');
  return rows.map((r) => r.name);
}

async function rolePermissions(client, roleName) {
  const { rows } = await client.query('SELECT permissions FROM roles WHERE name = $1', [roleName]);
  if (!rows[0]) return null;
  return Array.isArray(rows[0].permissions) ? rows[0].permissions : [];
}

function invalidRoleError(role, names) {
  return `Geçersiz rol: "${role}". Geçerli roller: ${names.join(', ')}`;
}

router.param('id', (req, res, next, id) => {
  if (!isUuid(id)) {
    return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
  }
  next();
});

// GET /api/users/assignable — Görev ve iş atamaları için yalın kullanıcı listesi (şifre vb. bayrakları içermez)
router.get('/assignable', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.role
       FROM users u
       JOIN roles r ON r.name = u.role
      WHERE r.permissions ? 'work_orders.manage' OR r.permissions ? 'work_orders.manage_all'
      ORDER BY u.name ASC`
  );
  res.json(rows);
});

// GET /api/users — Tüm kullanıcıları listeler (has_password yalnızca kullanıcı yönetimi yetkisi olanlara gösterilir)
router.get('/', async (req, res) => {
  const isAdmin = userHasPermission(req.user, 'users.manage');
  const query = isAdmin
    ? 'SELECT id, name, role, email, phone, (password_hash IS NOT NULL) AS has_password, (password_hash IS NOT NULL) AS "hasPassword" FROM users ORDER BY name'
    : 'SELECT id, name, role FROM users ORDER BY name';
  const { rows } = await pool.query(query);
  res.json(rows);
});

// POST /api/users — Yeni kullanıcı
router.post('/', requirePermission('users.manage'), async (req, res) => {
  const { name, role, password, email, phone } = req.body;
  if (!name || !role || !password) return res.status(400).json({ error: 'Ad, rol ve şifre gereklidir.' });

  const roleList = await validRoleNames();
  if (typeof role !== 'string' || !roleList.includes(role)) {
    return res.status(400).json({ error: invalidRoleError(role, roleList) });
  }

  const emailValue = normalizeEmail(email);
  if (emailValue === false) return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
  const phoneValue = normalizePhone(phone);
  if (phoneValue === false) return res.status(400).json({ error: 'Geçerli bir telefon numarası girin.' });

  const passwordCheck = validatePassword(password, { userName: name });
  if (!passwordCheck.ok) return res.status(400).json({ error: passwordCheck.error });

  const hash = await bcrypt.hash(password, 10);
  const { rows } = await pool.query(
    'INSERT INTO users (name, role, password_hash, email, phone) VALUES ($1,$2,$3,$4,$5) RETURNING id, name, role, email, phone, (password_hash IS NOT NULL) AS has_password, (password_hash IS NOT NULL) AS "hasPassword"',
    [name.trim(), role, hash, emailValue, phoneValue]
  );
  const newUser = rows[0];

  await logAudit(pool, {
    userId: req.user.id,
    userName: req.user.name,
    action: 'CREATE',
    entityType: 'user',
    entityId: newUser.id,
    details: { name: newUser.name, role: newUser.role, email: newUser.email },
    ipAddress: getClientIp(req),
  });

  res.status(201).json(newUser);
});

// PUT /api/users/:id — Kullanıcı düzenleme (kullanıcı yönetimi yetkisi veya kullanıcının kendisi)
router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const isSelf = req.user.id === id;
  const canManage = userHasPermission(req.user, 'users.manage');
  if (!isSelf && !canManage) {
    return res.status(403).json({ error: 'Bu kullanıcıyı düzenleme yetkiniz yok.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: targetRows } = await client.query(
      'SELECT id, name, role FROM users WHERE id = $1 FOR UPDATE',
      [id]
    );
    const target = targetRows[0];
    if (!target) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    }

    const { name, role, password, email, phone } = req.body;
    const fields = [];
    const values = [];
    let i = 1;

    if (name !== undefined) {
      fields.push(`name=$${i++}`);
      values.push(String(name).trim());
    }

    if (email !== undefined) {
      const emailValue = normalizeEmail(email);
      if (emailValue === false) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
      }
      fields.push(`email=$${i++}`);
      values.push(emailValue);
    }

    if (phone !== undefined) {
      const phoneValue = normalizePhone(phone);
      if (phoneValue === false) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Geçerli bir telefon numarası girin.' });
      }
      fields.push(`phone=$${i++}`);
      values.push(phoneValue);
    }

    if (role !== undefined) {
      const nextRole = typeof role === 'string' ? role : String(role == null ? '' : role);
      if (nextRole !== target.role) {
        if (isSelf) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Kendi rolünüzü değiştiremez veya düşüremezsiniz.' });
        }
        if (!canManage) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Rol değiştirme yetkiniz yok.' });
        }

        const roleList = await validRoleNames(client);
        if (!roleList.includes(nextRole)) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: invalidRoleError(nextRole, roleList) });
        }

        const currentPerms = (await rolePermissions(client, target.role)) || [];
        const nextPerms = (await rolePermissions(client, nextRole)) || [];
        for (const permission of ['roles.manage', 'users.manage']) {
          if (currentPerms.includes(permission) && !nextPerms.includes(permission)) {
            const { rows: remaining } = await client.query(
              `SELECT COUNT(*)::int AS count
                 FROM users u
                 JOIN roles r ON r.name = u.role
                WHERE u.id <> $1 AND r.permissions ? $2`,
              [id, permission]
            );
            if (!remaining[0] || remaining[0].count === 0) {
              await client.query('ROLLBACK');
              const message = permission === 'roles.manage'
                ? 'Sistemdeki son yönetici rolü değiştirilemez.'
                : 'Sistemde kullanıcı yönetimi yetkisi olan en az bir kullanıcı kalmalıdır.';
              return res.status(400).json({ error: message });
            }
          }
        }

        fields.push(`role=$${i++}`);
        values.push(nextRole);
      }
    }

    if (password) {
      let passwordOwnerName = name ? String(name).trim() : target.name;
      const passwordCheck = validatePassword(password, { userName: passwordOwnerName });
      if (!passwordCheck.ok) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: passwordCheck.error });
      }

      fields.push(`password_hash=$${i++}`);
      values.push(await bcrypt.hash(password, 10));
    }

    if (!fields.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Güncellenecek alan yok.' });
    }

    values.push(id);
    const { rows } = await client.query(
      `UPDATE users SET ${fields.join(', ')} WHERE id=$${i} RETURNING id, name, role, email, phone, (password_hash IS NOT NULL) AS has_password, (password_hash IS NOT NULL) AS "hasPassword"`,
      values
    );
    await client.query('COMMIT');

    const updatedUser = rows[0];

    await logAudit(pool, {
      userId: req.user.id,
      userName: req.user.name,
      action: 'UPDATE',
      entityType: 'user',
      entityId: updatedUser.id,
      details: { name: updatedUser.name, role: updatedUser.role, email: updatedUser.email, passwordChanged: !!password },
      ipAddress: getClientIp(req),
    });

    res.json(updatedUser);
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
});

// DELETE /api/users/:id — Kendini veya son yetkili yöneticiyi silemez
router.delete('/:id', requirePermission('users.delete'), async (req, res) => {
  if (req.user.id === req.params.id) {
    return res.status(400).json({ error: 'Kendi hesabınızı silemezsiniz.' });
  }

  const { rows: targetUser } = await pool.query(
    `SELECT u.name, u.role, COALESCE(r.permissions, '[]'::jsonb) AS permissions
       FROM users u
       LEFT JOIN roles r ON r.name = u.role
      WHERE u.id = $1`,
    [req.params.id]
  );
  if (!targetUser[0]) {
    return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
  }

  const targetPerms = Array.isArray(targetUser[0].permissions) ? targetUser[0].permissions : [];
  for (const permission of ['roles.manage', 'users.manage']) {
    if (!targetPerms.includes(permission)) continue;
    const { rows: remaining } = await pool.query(
      `SELECT COUNT(*)::int AS count
         FROM users u
         JOIN roles r ON r.name = u.role
        WHERE u.id <> $1 AND r.permissions ? $2`,
      [req.params.id, permission]
    );
    if (!remaining[0] || remaining[0].count === 0) {
      const message = permission === 'roles.manage'
        ? 'Sistemdeki son yönetici silinemez.'
        : 'Sistemde kullanıcı yönetimi yetkisi olan en az bir kullanıcı kalmalıdır.';
      return res.status(400).json({ error: message });
    }
  }

  await pool.query('DELETE FROM users WHERE id=$1', [req.params.id]);

  await logAudit(pool, {
    userId: req.user.id,
    userName: req.user.name,
    action: 'DELETE',
    entityType: 'user',
    entityId: req.params.id,
    details: { name: targetUser[0].name, role: targetUser[0].role },
    ipAddress: getClientIp(req),
  });

  res.status(204).end();
});

module.exports = router;
