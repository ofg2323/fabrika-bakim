const express = require('express');
const fs = require('fs');
const path = require('path');
const pool = require('../../db/pool');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { tempUpload, safeUnlink } = require('../../middleware/upload');
const { auditMutations } = require('../../middleware/audit-mutations');
const { toCamelSettings } = require('../../utils/formatters');

const router = express.Router();

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const LOGO_MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

async function ensureTemplateRow() {
  await pool.query('INSERT INTO print_template (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
}

// GET /api/settings/logo/image — Kurumsal logo görseli (herkese açık; giriş ekranı ve form yazdırma için)
// Logo veritabanında saklandığı için bu uç nokta sunucudaki uploads klasörüne bağımlı değildir.
router.get('/logo/image', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT logo_data, logo_mime, logo_updated_at FROM print_template WHERE id = 1'
    );
    const row = rows[0];
    if (!row || !row.logo_data) {
      return res.status(404).json({ error: 'Logo bulunamadı.' });
    }
    res.setHeader('Cache-Control', 'no-cache');
    if (row.logo_updated_at) {
      res.setHeader('Last-Modified', new Date(row.logo_updated_at).toUTCString());
    }
    res.type(row.logo_mime || 'image/png').send(row.logo_data);
  } catch (err) {
    console.error('Logo getirilemedi:', err);
    res.status(500).json({ error: 'Logo getirilemedi.' });
  }
});

router.use(requireAuth);
router.use(auditMutations('settings'));

// GET /api/settings — Baskı şablonu ve fabrika ayarları
router.get('/', async (req, res) => {
  let { rows } = await pool.query('SELECT * FROM print_template WHERE id = 1');
  if (!rows[0]) {
    await ensureTemplateRow();
    const retry = await pool.query('SELECT * FROM print_template WHERE id = 1');
    rows = retry.rows;
  }
  res.json(toCamelSettings(rows[0]));
});

const handleUpdateSettings = async (req, res) => {
  const {
    companyName,
    footerNote,
    pageSize,
    orientation,
    maint,
    fault,
  } = req.body;

  const { rows } = await pool.query(
    `UPDATE print_template
     SET company_name = COALESCE($1, company_name),
         footer_note = COALESCE($2, footer_note),
         page_size = COALESCE($3, page_size),
         orientation = COALESCE($4, orientation),
         maint_settings = COALESCE($5, maint_settings),
         fault_settings = COALESCE($6, fault_settings)
     WHERE id = 1
     RETURNING *`,
    [
      companyName !== undefined ? companyName.trim() : null,
      footerNote !== undefined ? footerNote.trim() : null,
      pageSize || null,
      orientation || null,
      maint ? JSON.stringify(maint) : null,
      fault ? JSON.stringify(fault) : null,
    ]
  );

  res.json(toCamelSettings(rows[0]));
};

// PUT & POST /api/settings — Baskı şablonu ve sistem ayarlarını güncelle
router.put('/', requirePermission('settings.manage'), handleUpdateSettings);
router.post('/', requirePermission('settings.manage'), handleUpdateSettings);

// POST /api/settings/logo — Firma logosu yükleme (görsel veritabanında saklanır)
router.post('/logo', requirePermission('settings.manage'), tempUpload.single('logo'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Yüklenecek bir logo dosyası seçilmedi.' });
  }

  const cleanupTemp = () => {
    try { safeUnlink(req.file.filename); } catch (_) {}
  };

  try {
    const extFromOriginal = path.extname(req.file.originalname || '').toLowerCase();
    const extFromStored = path.extname(req.file.filename || '').toLowerCase();
    const ext = LOGO_MIME_BY_EXT[extFromOriginal] ? extFromOriginal : extFromStored;
    const mime = LOGO_MIME_BY_EXT[ext];
    if (!mime) {
      cleanupTemp();
      return res.status(400).json({ error: 'Logo yalnızca JPG, PNG, WEBP veya ICO görseli olabilir.' });
    }
    if (req.file.size > MAX_LOGO_BYTES) {
      cleanupTemp();
      return res.status(400).json({ error: "Logo 2 MB'ı geçmemelidir." });
    }

    const data = await fs.promises.readFile(req.file.path);
    cleanupTemp();

    await ensureTemplateRow();
    const { rows: existing } = await pool.query('SELECT logo_storage_key FROM print_template WHERE id = 1');
    if (existing[0] && existing[0].logo_storage_key) {
      safeUnlink(existing[0].logo_storage_key);
    }

    const { rows } = await pool.query(
      `UPDATE print_template
       SET logo_data = $1,
           logo_mime = $2,
           logo_updated_at = now(),
           logo_storage_key = NULL
       WHERE id = 1
       RETURNING *`,
      [data, mime]
    );

    res.json(toCamelSettings(rows[0]));
  } catch (err) {
    cleanupTemp();
    console.error('Logo kaydedilemedi:', err);
    res.status(500).json({ error: 'Logo kaydedilemedi.' });
  }
});

// DELETE /api/settings/logo — Firma logosunu kaldırma
router.delete('/logo', requirePermission('settings.manage'), async (req, res) => {
  try {
    await ensureTemplateRow();
    const { rows: existing } = await pool.query('SELECT logo_storage_key FROM print_template WHERE id = 1');
    if (existing[0] && existing[0].logo_storage_key) {
      safeUnlink(existing[0].logo_storage_key);
    }

    const { rows } = await pool.query(
      `UPDATE print_template
       SET logo_data = NULL,
           logo_mime = NULL,
           logo_updated_at = NULL,
           logo_storage_key = NULL
       WHERE id = 1
       RETURNING *`
    );

    res.json(toCamelSettings(rows[0]));
  } catch (err) {
    console.error('Logo kaldırılamadı:', err);
    res.status(500).json({ error: 'Logo kaldırılamadı.' });
  }
});

module.exports = router;
