// Rol tabanlı yetki yönetimi (RBAC) kataloğu ve varsayılan roller.
//
// Bu dosya hem API yetki kontrolleri hem de arayüzdeki rol düzenleme ekranı
// tarafından kullanılan modül/yetki anahtarlarını tanımlar. Veritabanındaki
// `roles` tablosu bu katalogdaki anahtarları JSONB dizileri olarak saklar.
'use strict';

const MODULES = [
  { key: 'panel', label: 'Panel', icon: '📋' },
  { key: 'assets', label: 'Varlıklar', icon: '🏷️' },
  { key: 'groups', label: 'Varlık Grupları', icon: '🗂️' },
  { key: 'maint', label: 'Bakımlar', icon: '🛠️' },
  { key: 'workorders', label: 'İş Emirleri', icon: '🧾' },
  { key: 'extmaint', label: 'Dış Bakım', icon: '🧰' },
  { key: 'inspection', label: 'Muayene', icon: '🔍' },
  { key: 'calibration', label: 'Kalibrasyon', icon: '📐' },
  { key: 'faults', label: 'Arızalar', icon: '⚠️' },
  { key: 'notifications', label: 'Bildirimler', icon: '🔔' },
  { key: 'stock', label: 'Stok', icon: '📦' },
  { key: 'projects', label: 'Projeler', icon: '📁' },
  { key: 'reports', label: 'Raporlar', icon: '📊' },
  { key: 'costs', label: 'Maliyet Raporu', icon: '💰' },
  { key: 'settings', label: 'Ayarlar', icon: '⚙️' },
];

const PERMISSIONS = [
  // Varlıklar
  { key: 'assets.manage', group: 'Varlıklar', label: 'Varlık ekleme, düzenleme ve yedek parça tanımlama' },
  { key: 'assets.attachments', group: 'Varlıklar', label: 'Varlık ek dosyalarını ekleme / silme' },
  { key: 'assets.delete', group: 'Varlıklar', label: 'Varlık silme' },
  { key: 'asset_groups.manage', group: 'Varlıklar', label: 'Varlık grubu ekleme / düzenleme' },
  { key: 'asset_groups.delete', group: 'Varlıklar', label: 'Varlık grubu silme' },

  // Bakım ve iş emirleri
  { key: 'maintenance.manage', group: 'Bakım & İş Emirleri', label: 'Bakım kaydı ekleme / düzenleme ve ek dosya işlemleri' },
  { key: 'maintenance.delete', group: 'Bakım & İş Emirleri', label: 'Bakım kaydı silme' },
  { key: 'work_orders.manage', group: 'Bakım & İş Emirleri', label: 'İş emri oluşturma / güncelleme ve kendi işlerini yönetme' },
  { key: 'work_orders.manage_all', group: 'Bakım & İş Emirleri', label: 'Tüm iş emirlerini yönetme ve başkalarına atama' },
  { key: 'work_orders.generate', group: 'Bakım & İş Emirleri', label: 'Otomatik iş emri üretme' },
  { key: 'work_orders.delete', group: 'Bakım & İş Emirleri', label: 'İş emri silme' },

  // Muayene, dış bakım, kalibrasyon
  { key: 'inspections.manage', group: 'Muayene, Dış Bakım & Kalibrasyon', label: 'Muayene kaydı ekleme / düzenleme ve belge işlemleri' },
  { key: 'inspections.delete', group: 'Muayene, Dış Bakım & Kalibrasyon', label: 'Muayene kaydı silme' },
  { key: 'ext_maintenance.manage', group: 'Muayene, Dış Bakım & Kalibrasyon', label: 'Dış bakım kaydı ekleme / düzenleme ve belge işlemleri' },
  { key: 'ext_maintenance.delete', group: 'Muayene, Dış Bakım & Kalibrasyon', label: 'Dış bakım kaydı silme' },
  { key: 'calibrations.manage', group: 'Muayene, Dış Bakım & Kalibrasyon', label: 'Kalibrasyon kaydı ekleme / düzenleme ve sertifika işlemleri' },
  { key: 'calibrations.delete', group: 'Muayene, Dış Bakım & Kalibrasyon', label: 'Kalibrasyon kaydı silme' },

  // Arızalar
  { key: 'faults.manage', group: 'Arızalar', label: 'Arıza bildirme / güncelleme, toplu yükleme ve ek dosya işlemleri' },
  { key: 'faults.delete', group: 'Arızalar', label: 'Arıza kaydı silme' },
  { key: 'fault_approvals.manage', group: 'Arızalar', label: 'Arıza onay bildirimlerini görüntüleme ve karar verme' },

  // Stok
  { key: 'stock.manage', group: 'Stok & Satın Alma', label: 'Malzeme, tedarikçi, ihtiyaç, satın alma ve stok hareketi ekleme / düzenleme' },
  { key: 'materials.delete', group: 'Stok & Satın Alma', label: 'Malzeme silme' },
  { key: 'suppliers.delete', group: 'Stok & Satın Alma', label: 'Tedarikçi silme' },
  { key: 'purchases.delete', group: 'Stok & Satın Alma', label: 'Satın alma kaydı silme' },
  { key: 'needs.delete', group: 'Stok & Satın Alma', label: 'İhtiyaç listesi kaydı silme' },
  { key: 'stock_movements.delete', group: 'Stok & Satın Alma', label: 'Stok hareketi silme' },

  // Projeler
  { key: 'projects.manage', group: 'Projeler', label: 'Proje, görev, teklif ve bütçe ekleme / düzenleme' },
  { key: 'projects.update_progress', group: 'Projeler', label: 'Proje ilerleme kaydı ekleme / düzenleme' },
  { key: 'projects.delete_items', group: 'Projeler', label: 'Proje görev, teklif ve ilerleme kaydı silme' },
  { key: 'projects.delete', group: 'Projeler', label: 'Proje silme' },

  // Sistem
  { key: 'reports.view', group: 'Sistem', label: 'Raporları görüntüleme' },
  { key: 'notifications.manage', group: 'Sistem', label: 'Sistem bildirim ayarları ve gönderim kuyruğu yönetimi' },
  { key: 'settings.manage', group: 'Sistem', label: 'Sistem ayarları, form şablonları ve toplu veri yükleme' },
  { key: 'audit.view', group: 'Sistem', label: 'Denetim izini görüntüleme' },
  { key: 'backups.manage', group: 'Sistem', label: 'Yedekleme, geri yükleme ve dosya kurtarma' },
  { key: 'users.manage', group: 'Sistem', label: 'Kullanıcı oluşturma / düzenleme ve rol atama' },
  { key: 'users.delete', group: 'Sistem', label: 'Kullanıcı silme' },
  { key: 'roles.manage', group: 'Sistem', label: 'Rol ekleme / düzenleme / silme ve yetki atama' },
];

const ALL_MODULE_KEYS = MODULES.map((m) => m.key);
const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

// Yerleşik rollerin varsayılan tanımları. Migration bu değerleri seed eder;
// arayüzdeki rol düzenleme ekranı da bu katalogdan beslenir.
const DEFAULT_ROLES = {
  Yönetici: {
    description: 'Tüm sistem yetkilerine sahip sistem yöneticisi.',
    permissions: ALL_PERMISSION_KEYS,
    modules: ALL_MODULE_KEYS,
    isSystem: true,
  },
  Teknisyen: {
    description: 'Bakım, arıza, muayene, proje ve raporlama işlemlerini yürüten saha kullanıcısı.',
    permissions: [
      'assets.attachments',
      'asset_groups.manage',
      'maintenance.manage',
      'work_orders.manage',
      'inspections.manage',
      'ext_maintenance.manage',
      'calibrations.manage',
      'faults.manage',
      'projects.manage',
      'projects.update_progress',
      'projects.delete_items',
      'reports.view',
      'settings.manage',
    ],
    modules: [
      'panel', 'assets', 'groups', 'maint', 'workorders', 'extmaint',
      'inspection', 'calibration', 'faults', 'stock', 'projects',
      'reports', 'costs', 'settings',
    ],
    isSystem: true,
  },
  'Depo Sorumlusu': {
    description: 'Stok, satın alma ve ihtiyaç listesi süreçlerini yöneten depo kullanıcısı.',
    permissions: [
      'stock.manage',
      'needs.delete',
      'stock_movements.delete',
    ],
    modules: [
      'panel', 'stock', 'maint', 'extmaint', 'inspection', 'calibration', 'faults', 'assets',
    ],
    isSystem: true,
  },
};

function uniqueStrings(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => String(v == null ? '' : v).trim()).filter(Boolean))];
}

function normalizeModules(value) {
  const allowed = new Set(ALL_MODULE_KEYS);
  return uniqueStrings(value).filter((k) => allowed.has(k));
}

function normalizePermissions(value) {
  const allowed = new Set(ALL_PERMISSION_KEYS);
  return uniqueStrings(value).filter((k) => allowed.has(k));
}

function unknownKeys(value, allowedKeys) {
  if (!Array.isArray(value)) return [];
  const allowed = new Set(allowedKeys);
  return uniqueStrings(value).filter((k) => !allowed.has(k));
}

module.exports = {
  MODULES,
  PERMISSIONS,
  ALL_MODULE_KEYS,
  ALL_PERMISSION_KEYS,
  DEFAULT_ROLES,
  normalizeModules,
  normalizePermissions,
  unknownKeys,
};
