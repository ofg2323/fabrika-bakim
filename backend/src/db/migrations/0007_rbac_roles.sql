-- P5: Rol tabanlı yetki yönetimi (RBAC)
--
-- Bu migration:
--   1) Dinamik roller için `roles` tablosunu oluşturur (yetkiler ve görünür
--      modüller JSONB dizileri olarak saklanır),
--   2) Yerleşik Yönetici / Teknisyen / Depo Sorumlusu rollerini mevcut
--      davranışı birebir koruyan varsayılan yetki ve modüllerle seed eder,
--   3) `users.role` üzerindeki sabit CHECK kısıtını kaldırıp `roles(name)`
--      yabancı anahtarına bağlar (rol adı değişince kullanıcılar da güncellenir,
--      atanmış rol silinemez).

CREATE TABLE IF NOT EXISTS roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  modules JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_name_lower ON roles (lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_name_exact ON roles (name);

INSERT INTO roles (name, description, permissions, modules, is_system) VALUES
(
  'Yönetici',
  'Tüm sistem yetkilerine sahip sistem yöneticisi.',
  '[
    "assets.manage","assets.attachments","assets.delete",
    "asset_groups.manage","asset_groups.delete",
    "maintenance.manage","maintenance.delete",
    "work_orders.manage","work_orders.manage_all","work_orders.generate","work_orders.delete",
    "inspections.manage","inspections.delete",
    "ext_maintenance.manage","ext_maintenance.delete",
    "calibrations.manage","calibrations.delete",
    "faults.manage","faults.delete","fault_approvals.manage",
    "stock.manage","materials.delete","suppliers.delete","purchases.delete","needs.delete","stock_movements.delete",
    "projects.manage","projects.update_progress","projects.delete_items","projects.delete",
    "reports.view","notifications.manage","settings.manage","audit.view","backups.manage",
    "users.manage","users.delete","roles.manage"
  ]'::jsonb,
  '[
    "panel","assets","groups","maint","workorders","extmaint","inspection",
    "calibration","faults","notifications","stock","projects","reports","costs","settings"
  ]'::jsonb,
  true
),
(
  'Teknisyen',
  'Bakım, arıza, muayene, proje ve raporlama işlemlerini yürüten saha kullanıcısı.',
  '[
    "assets.attachments",
    "asset_groups.manage",
    "maintenance.manage",
    "work_orders.manage",
    "inspections.manage",
    "ext_maintenance.manage",
    "calibrations.manage",
    "faults.manage",
    "projects.manage","projects.update_progress","projects.delete_items",
    "reports.view","settings.manage"
  ]'::jsonb,
  '[
    "panel","assets","groups","maint","workorders","extmaint","inspection",
    "calibration","faults","stock","projects","reports","costs","settings"
  ]'::jsonb,
  true
),
(
  'Depo Sorumlusu',
  'Stok, satın alma ve ihtiyaç listesi süreçlerini yöneten depo kullanıcısı.',
  '[
    "stock.manage","needs.delete","stock_movements.delete"
  ]'::jsonb,
  '[
    "panel","stock","maint","extmaint","inspection","calibration","faults","assets"
  ]'::jsonb,
  true
)
ON CONFLICT DO NOTHING;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;

DO $$
BEGIN
  ALTER TABLE users
    ADD CONSTRAINT users_role_fkey
    FOREIGN KEY (role) REFERENCES roles(name)
    ON UPDATE CASCADE
    ON DELETE RESTRICT;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);
