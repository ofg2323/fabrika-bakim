# 🏭 Fabrika Bakım Yönetimi (CMMS) — Tam Sürüm

Endüstriyel tesisler, üretim sahaları ve fabrikalar için geliştirilmiş; **varlık (ekipman), periyodik bakım, arıza müdahale, yasal muayene, dış servis, malzeme & yedek parça stoğu, satın alma, proje yönetimi ve maliyet takibini** tek çatı altında toplayan kurumsal ölçekli **Bilgisayarlı Bakım Yönetim Sistemi (Computerized Maintenance Management System — CMMS)**.

Uygulama; modern bir **PWA (Progressive Web App)** arayüzü, **Node.js / Express** tabanlı RESTful backend mimarisi ve **PostgreSQL** ilişkisel veritabanı ile tam entegre çalışır.

---

## 📑 İçindekiler

- [Genel Bakış ve Temel Özellikler](#-genel-bakış-ve-temel-özellikler)
- [Fonksiyonel Modüller](#-fonksiyonel-modüller)
- [Mimari ve Teknoloji Yığını](#-mimari-ve-teknoloji-yığını)
- [Proje Dizin Yapısı](#-proje-dizin-yapısı)
- [Veritabanı Mimarisi ve Veri Modeli](#-veritabanı-mimarisi-ve-veri-modeli)
- [Kurulum ve Çalıştırma](#-kurulum-ve-çalıştırma)
- [PWA (Çevrimdışı / Mobil) Kullanımı](#-pwa-çevrimdışı--mobil-kullanımı)
- [REST API Referansı](#-rest-api-referansı)
- [Güvenlik ve Performans Önlemleri](#-güvenlik-ve-performans-önlemleri)
- [Testler ve Kalite Doğrulama](#-testler-ve-kalite-doğrulama)
- [Üretim (Production) ve Dağıtım Rehberi](#-üretim-production-ve-dağıtım-rehberi)

---

## 🌟 Genel Bakış ve Temel Özellikler

- **Uçtan Uca Bakım Yönetimi**: Planlı/periyodik koruyucu bakımlar, kestirimci kontroller ve beklenmeyen arıza kayıtlarının anlık yönetimi.
- **Otomatik Sayaç & Takip Numaraları**: Tüm iş emirleri yarış durumuna (race condition) karşı korumalı PostgreSQL atomik sayaçları ile kurumsal kodlarla etiketlenir (`A00001` Arıza, `B00001` Bakım, `C00001` Muayene, `D00001` Dış Bakım, `K00001` Kalibrasyon, `P00001` Proje).
- **Yedek Parça ve Stok Entegrasyonu**: Bakım ve arıza müdahalelerinde harcanan parçaların otomatik stoktan düşülmesi ve maliyetlerin iş emrine yansıtılması; arıza ve bakım düzenleme pencerelerinde 600+ envanter kalemini anında listeleyen Türkçe karakter uyumlu arama.
- **Katı Yönetici Silme Yetkisi (Strict RBAC Deletion)**: Yanlışlıkla veya yetkisiz veri silinmelerini önlemek adına girilen tüm kayıtların (Varlık, Bakım, Arıza, Muayene, Dış Bakım, Kalibrasyon, Malzeme, Satın Alma, Proje vb.) silinmesi yalnızca `Yönetici` rolüne tahsis edilmiştir.
- **Otomatik Kritik Stok Tespiti**: Minimum seviyenin altına düşen malzemelerin otomatik olarak ihtiyaç listesine düşmesi.
- **Satın Alma — Stok — İhtiyaç Zinciri (Atomik Transaction)**: Satın alma onaylandığında stok bakiyesinin artırılması, stok hareket günlüğünün oluşturulması ve açık talebin kapatılmasının tek bir veritabanı işlemi (`BEGIN ... COMMIT`) ile garanti altına alınması.
- **Yasal Muayene ve Taşeron Servis Takibi**: Basınçlı kaplar, kaldırma araçları vb. için periyodik kontrol döngüleri, akredite firma ve sertifika/rapor arşivleme.
- **Ölçüm Cihazı ve Kalibrasyon Yönetimi**: ISO ve metrolojik standartlara uygun cihaz kalibrasyon takibi, akredite kalibrasyon kuruluşu, geçerlilik süresi ve sertifika arşivi.
- **Proje ve CAPEX Yönetimi**: Fabrika revizyon ve yatırım projeleri için alt görevler, tedarikçi teklifleri, bütçe revizyon geçmişi ve gerçekleşen harcama takibi.
- **Raporlama ve Analitik**: MTTR/MTBF, zamanında tamamlama uyumu, en çok arızalanan ve en maliyetli varlıklar, teknisyen iş yükü ve maliyet trendi; tarih aralığı, aylık/haftalık kırılım, CSV ve PDF çıktısı.
- **Bildirimler (E-posta / SMS / WhatsApp)**: Geciken ve yaklaşan bakım, yeni arıza/iş emri ataması, kritik stok, muayene ve kalibrasyon vadeleri için otomatik bildirim; Türkçe ve düzenlenebilir şablonlar, gönderim kuyruğu (outbox), yeniden deneme, günlük/haftalık yönetici özeti.
- **Yedekleme ve Geri Yükleme**: Ayarlar ekranından tek tıkla veritabanı (`pg_dump`) ve yüklenen dosya yedeği; günlük otomatik yedek, saklama/sayı sınırı, indirme, silme ve onaylı geri yükleme (öncesinde otomatik güvenlik yedeği).
- **Kurumsal İş Emri Yazdırma (Baskı Şablonu)**: Özelleştirilebilir fabrika logosu, firma başlığı ve form kuralları ile A4 formatında temiz iş emri ve bakım raporu dökümleri.
- **Progressive Web App (PWA)**: Kurulum gerektirmeden masaüstü ve mobil cihazlara doğrudan yüklenebilir (Service Worker ve Web App Manifest destekli).
- **Mobil Saha, QR Etiket ve Çevrimdışı Kuyruk**: Varlık ve iş emirleri için A4 toplu QR etiket üretimi/yazdırma, telefondan kamerayla veya fotoğraftan QR okutma, derin bağlantı ile varlık/iş emri açma, fotoğrafı yüklemeden önce tarayıcıda küçültme ve bağlantı kesildiğinde bakım/arıza kayıtlarını otomatik gönderen iyimser çevrimdışı kuyruk.

---

## 🧩 Fonksiyonel Modüller

| Modül | Uç Nokta | Yetki Rolleri (Yazma / Silme) | Açıklama |
| :--- | :--- | :--- | :--- |
| **Kimlik Doğrulama** | `/api/auth` | Herkese Açık | JWT tabanlı oturum açma, ilk yönetici kurulumu (`/first-admin`), kullanıcı giriş listesi. |
| **Kullanıcı Yönetimi** | `/api/users` | Yönetici / Yönetici (Silme) | `Yönetici`, `Teknisyen`, `Depo Sorumlusu` rolleri, şifre ve profil yönetimi. |
| **Varlık Grupları** | `/api/asset-groups` | Yönetici / Yönetici (Silme) | Varlık kategorizasyonu, periyot günleri, dinamik kontrol listeleri (Checklist), muayene, dış bakım ve kalibrasyon ayarları. |
| **Varlıklar (Ekipmanlar)** | `/api/assets` | Tüm Roller / Yönetici (Silme) | Makine kartları, hiyerarşik üst/alt varlık ağacı, QR etiket üretimi/yazdırma ve kameradan okutma, ekler (resim/şema/PDF), yedek parça ilişkileri. |
| **Malzeme & Envanter** | `/api/materials` | Depo, Yönetici / Yönetici (Silme) | Malzeme kartları, birimler, birim maliyet, kritik stok seviyesi (`min_qty`), anlık stok düzeltme (`/adjust`), Türkçe diyakritik uyumlu arama. |
| **Stok Hareketleri** | `/api/stock` | Depo, Yönetici / Depo, Yönetici (Silme) | Giriş/Çıkış logları, işlem nedeni, kullanıcı izi, anlık KPI özeti (`/summary`), hareket silindiğinde stoku otomatik geri alma. |
| **İhtiyaç Listesi** | `/api/needs-list` | Tüm Roller / Depo, Yönetici (Silme) | Malzeme talepleri, `?includeAuto=true` ile kritik stokları otomatik listeleme, talep onay durumları. |
| **Satın Alma** | `/api/purchases` | Depo, Yönetici / Yönetici (Silme) | Satın alma kayıtları, otomatik stok girişi ve ihtiyaç karşılama (Atomik Transaction), silindiğinde stoku geri alma koruması. |
| **Periyodik Bakımlar** | `/api/maintenance` | Teknisyen, Yönetici / Yönetici (Silme) | İş emirleri (`B00001`), checklist yanıtları, parça sarfiyatı ve stok düşümü, işçilik ve ek maliyet hesabı, silindiğinde stoka iade. |
| **İş Emirleri (Work Orders)** | `/api/work-orders` | Teknisyen, Yönetici / Yönetici (Silme) | Planlama ve yürütme bileti (`W00001`): Planlandı → Atandı → Devam Ediyor → Tamamlandı / İptal, öncelik, vade, erteleme sayacı, durum geçmişi, "Benim İşlerim" kuyruğu ve vadeden otomatik üretim. |
| **Raporlama & Analitik** | `/api/reports` | Yönetici, Teknisyen | Sunucu tarafında hesaplanan KPI'lar: MTTR/MTBF, zamanında tamamlama uyumu, geciken iş emirleri, en çok arızalanan/maliyetli varlıklar, teknisyen iş yükü, maliyet ve iş emri trendi (aylık/haftalık), grup bazında uyum oranı. Tarih aralığı varsayılan son 30 gün. |
| **Bildirimler** | `/api/notifications` | Yönetici | SMTP e-posta, SMS/WhatsApp webhook kanalları; bakım/muayene/kalibrasyon vadeleri, kritik stok ve atama bildirimleri; düzenlenebilir Türkçe şablonlar, gönderim kuyruğu ve yeniden deneme, günlük/haftalık özet. |
| **Yedekleme** | `/api/backups` | Yönetici | `pg_dump` veritabanı ve `tar.gz` dosya yedeği, günlük otomatik yedek, saklama/sayı sınırı, indirme/silme, onaylı geri yükleme ve dışarıdan `.dump` yükleme. |
| **Arıza Takip** | `/api/faults` | Tüm Roller / Yönetici (Silme) | Hızlı arıza bildirme (`A00001`), teknisyen atama, otomatik varlık durum güncellemesi ('Arızalı' ↔ 'Aktif'), görsel/belge yükleme, toplu arıza içe aktarımı (`/bulk`). |
| **Yasal Muayeneler** | `/api/inspections` | Yönetici, Teknisyen / Yönetici (Silme) | Grup bazlı periyodik muayeneler (`C00001`), çoklu varlık bağlama, rapor/sertifika yükleme, muayene takvimi güncelleme. |
| **Dış Bakım (Taşeron)** | `/api/ext-maintenance` | Yönetici, Teknisyen / Yönetici (Silme) | Yetkili servis ve dış bakım kayıtları (`D00001`), servis sertifikaları, maliyet ve garanti takibi. |
| **Kalibrasyon Yönetimi** | `/api/calibrations` | Yönetici, Teknisyen / Yönetici (Silme) | Ölçüm aletleri ve cihazların periyodik kalibrasyonları (`K00001`), akredite laboratuvar takibi, geçerlilik takvimi ve sertifika/rapor yükleme. |
| **Tedarikçiler** | `/api/suppliers` | Depo, Yönetici / Yönetici (Silme) | Firma rehberi, yetkili kişi, iletişim bilgileri, ödeme vadeleri. |
| **Projeler** | `/api/projects` | Yönetici, Teknisyen / Yönetici (Silme) | Yatırım/revizyon projeleri (`P00001`), alt görevler, tedarikçi teklifleri, bütçe revizyonları, ilerleme günlükleri. |
| **Baskı & Sistem Ayarları** | `/api/settings` | Yönetici / Yönetici | Fabrika adı, kurumsal logo yükleme, A4 form baskı görünüm ayarları. |
| **Denetim İzi (Audit Logs)** | `/api/audit-logs` | Yönetici (Sadece Okuma) | Sistem genelindeki kritik veri değişiklikleri (kim, ne zaman, hangi IP, işlem, eski/yeni veri). |

---

## 🛠️ Mimari ve Teknoloji Yığını

```
┌────────────────────────────────────────────────────────┐
│                   İstemci Katmanı                      │
│   fabrika-bakim.html (SPA / PWA)                       │
│   ├── api-client.js (Fetch API & JWT Token Yönetimi)   │
│   ├── cmms-sync.js  (Reaktif Veri Eşitleme & Toast)    │
│   ├── qr-tools.js   (QR Etiket, Tarayıcı, Derin Link)  │
│   ├── vendor/       (qrcode-generator + jsQR)          │
│   └── sw.js + manifest.json (PWA & Çevrimdışı Önbellek)│
└──────────────────────────┬─────────────────────────────┘
                           │ HTTP / JSON / Multipart
                           ▼
┌────────────────────────────────────────────────────────┐
│                   Backend REST API                     │
│   Node.js & Express (backend/src/server.js)            │
│   ├── Güvenlik: Helmet, Rate Limiter, CORS             │
│   ├── Kimlik & Yetki: JWT, bcryptjs, RBAC Middleware   │
│   ├── Dosya Yükleme: Multer (MIME & Traversal Korumalı)│
│   └── Modüler Rotalar: /api/*                          │
└──────────────────────────┬─────────────────────────────┘
                           │ SQL / Connection Pool (pg)
                           ▼
┌────────────────────────────────────────────────────────┐
│                  Veritabanı Katmanı                    │
│   PostgreSQL (schema.sql)                              │
│   ├── UUID v4 (pgcrypto), Foreign Key İndeksleri       │
│   ├── Atomik Sayaç Fonksiyonu (get_next_counter)       │
│   └── Transaction Yönetimi (BEGIN ... COMMIT)          │
└────────────────────────────────────────────────────────┘
```

### Frontend
- **Teknoloji**: Saf JavaScript (Vanilla ES6+), HTML5, Modern CSS3.
- **UI/UX Standartları**: CSS değişkenleri (`--primary`, `--sidebar`, vb.), Flexbox & CSS Grid, WCAG AA 4.7:1 kontrast uyumluluğu, klavye odaklanma erişilebilirliği.
- **PWA Desteği**: `manifest.json` ve `sw.js` ile bağımsız masaüstü/mobil uygulama olarak yüklenebilme.
- **Senkronizasyon**: `api-client.js` ve `cmms-sync.js` ile reaktif arayüz güncelleme ve modern Toast hata/başarı bildirimleri.
- **Mobil Saha**: `qr-tools.js` ile QR etiket üretimi/yazdırma, kameradan/fotoğraftan okuma ve `?asset=` / `?wo=` derin bağlantıları; `api-client.js` içindeki çevrimdışı kuyruk ve `cmms-sync.js` içindeki fotoğraf sıkıştırma.

### Backend
- **Platform**: [Node.js](https://nodejs.org/) (CommonJS).
- **Framework**: Express.js, `express-async-errors`.
- **Güvenlik Kütüphaneleri**: `helmet` (CSP, başlık güvenliği), `express-rate-limit` (brute-force ve DoS engelleme), `cors`.
- **Yetkilendirme**: `jsonwebtoken` (JWT), `bcryptjs` (şifreleme).
- **Dosya İşleme**: `multer` (güvenli disk depolama, MIME tip kontrolü, 100MB sınır).

### Veritabanı
- **PostgreSQL 14+**: Tüm birincil anahtarlar için `UUID` (`gen_random_uuid()`).
- **Veri Bütünlüğü**: `CASCADE` ve `SET NULL` kural tanımları, tüm yabancı anahtarlarda (Foreign Key) arama performans indeksleri.
- **Atomik Sayaçlar**: Eşzamanlı işlemlerde çakışmayı önleyen `get_next_counter(kind)` SQL saklı yordamı.

---

## 📁 Proje Dizin Yapısı

```text
fabrika-bakim-backend/
├── api-client.js              # Tarayıcı için REST API istemci kütüphanesi (JWT ve Fetch sarmalayıcı)
├── cmms-sync.js               # Frontend UI ve backend API senkronizasyon katmanı
├── qr-tools.js                # QR etiket üretimi, kamera/fotoğraf tarayıcı ve derin bağlantılar (P3)
├── vendor/                    # Yerel QR kütüphaneleri (qrcode-generator, jsQR)
├── fabrika-bakim.html         # Tek sayfa uygulama (SPA) ana kullanıcı arayüzü
├── favicon.ico                # Web favicon ikonu
├── icon-192.png               # PWA 192x192 uygulama ikonu
├── icon-512.png               # PWA 512x512 yüksek çözünürlüklü uygulama ikonu
├── manifest.json              # PWA manifest dosyası
├── sw.js                      # PWA Service Worker dosyası
│
└── backend/
    ├── .env                   # Aktif ortam değişkenleri (PostgreSQL bağlantısı, JWT anahtarı)
    ├── .env.example           # Ortam değişkenleri örnek şablonu
    ├── package.json           # Node.js bağımlılıkları ve çalıştırma komutları
    ├── package-lock.json      # Kilitlenmiş bağımlılık ağacı
    │
    ├── src/
    │   ├── server.js          # Express sunucusu ana giriş noktası, middleware ve rota tanımları
    │   ├── db/
    │   │   ├── init.js        # 'npm run db:init' çalıştırıcısı (schema.sql'i uygular)
    │   │   ├── pool.js        # pg.Pool PostgreSQL bağlantı havuzu yapılandırması
    │   │   └── schema.sql     # PostgreSQL tablo tanımları, indeksler ve sayaç fonksiyonları
    │   ├── middleware/
    │   │   ├── auth.js        # JWT doğrulama (requireAuth) ve rol kontrolü (requireRole)
    │   │   └── upload.js      # Multer yapılandırması, MIME kontrolleri ve dosya silme yardımcıları
    │   ├── utils/
    │   │   ├── counters.js    # Atomik takip numarası üreticisi (A00001, B00001...)
    │   │   └── formatters.js  # DB (snake_case) <-> API (camelCase) veri dönüştürücüleri
    │   └── modules/           # Modüler iş mantığı rotaları
    │       ├── asset-groups/  # Varlık grupları ve checklist şablonları
    │       ├── assets/        # Varlık CRUD, ekler ve yedek parça ilişkileri
    │       ├── audit-logs/    # Merkezi denetim izi ve log sorguları
    │       ├── auth/          # Giriş, ilk yönetici kaydı ve genel kullanıcı listesi
    │       ├── calibrations/  # Ölçüm cihazı kalibrasyon kayıtları ve sertifikaları
    │       ├── ext-maintenance/# Taşeron dış bakım kayıtları ve sertifikaları
    │       ├── faults/        # Arıza yönetimi, parça kullanımı ve durum güncellemesi
    │       ├── inspections/   # Yasal muayene kayıtları ve sertifikaları
    │       ├── maintenance/   # Periyodik ve arızi bakım iş emirleri
    │       ├── materials/     # Malzeme ve stok kartları
    │       ├── needs-list/    # İhtiyaç listesi ve otomatik kritik stok tespiti
    │       ├── projects/      # Yatırım projeleri, görevler, teklifler ve bütçe
    │       ├── purchases/     # Satın alma işlemleri ve atomik stok artırımı
    │       ├── settings/      # Sistem ayarları, kurumsal logo ve baskı şablonu
    │       ├── stock/         # Stok giriş/çıkış günlükleri ve KPI özeti
    │       ├── suppliers/     # Tedarikçi rehberi
    │       └── users/         # Kullanıcı yönetimi ve yetkilendirme
    │
    ├── scripts/
    │   ├── setup-db.js        # Yerel PostgreSQL rol ve veritabanı otomatik kurulum betiği
    │   └── generate-icon.js   # PWA ikonlarını sıfırdan üreten yardımcı betik
    │
    ├── tests/                 # 'node:test' tabanlı entegrasyon ve birim test paketleri
    │   ├── helpers.js         # Test API istemcisi ve admin token üreticisi
    │   ├── 01_auth_users.test.js
    │   ├── 02_assets_groups.test.js
    │   ├── 03_materials_stock_purchases.test.js
    │   ├── 04_maintenance_faults.test.js
    │   ├── 05_inspections_extmaint.test.js
    │   ├── 06_projects_settings.test.js
    │   ├── 07_security_static.test.js
    │   ├── 08_p1_features.test.js
    │   ├── 09_calibration_stock_del_fault_bulk.test.js
    │   ├── 10_admin_delete_permissions.test.js
    │   ├── 11_fault_bulk_dates_and_status.test.js
    │   ├── 12_realtime_sync.test.js
    │   ├── 13_fault_approval_notifications.test.js
    │   ├── 14_work_orders.test.js
    │   ├── 15_reports.test.js
    │   └── 16_notifications.test.js
    │
    └── uploads/               # Yüklenen görseller, sertifikalar, logolar ve PDF belgeleri
```

---

## 🗄️ Veritabanı Mimarisi ve Veri Modeli

PostgreSQL veritabanında 20'den fazla tablo ve özel işlev bulunmaktadır:

```mermaid
erDiagram
    USERS ||--o{ ASSETS : "sahip/sorumlu"
    USERS ||--o{ MAINTENANCE_RECORDS : "tamamlayan"
    USERS ||--o{ FAULTS : "bildiren / atanan"
    USERS ||--o{ STOCK_MOVEMENTS : "işlem yapan"
    USERS ||--o{ PURCHASES : "satın alan"
    USERS ||--o{ PROJECTS : "proje sorumlusu"
    USERS ||--o{ CALIBRATION_RECORDS : "kalibrasyon yapan"
    USERS ||--o{ AUDIT_LOGS : "işlem sahibi"

    ASSET_GROUPS ||--o{ ASSETS : "içerir"
    ASSET_GROUPS ||--o{ INSPECTION_RECORDS : "muayene edilir"
    ASSET_GROUPS ||--o{ EXT_MAINT_RECORDS : "dış bakım yapılır"

    ASSETS ||--o{ MAINTENANCE_RECORDS : "bakım geçmişi"
    ASSETS ||--o{ FAULTS : "arıza geçmişi"
    ASSETS ||--o{ ASSET_ATTACHMENTS : "ekler"
    ASSETS }|--|{ MATERIALS : "yedek parçalar"
    ASSETS ||--o{ CALIBRATION_RECORD_ASSETS : "kalibre edilen cihazlar"

    SUPPLIERS ||--o{ MATERIALS : "varsayılan tedarikçi"
    SUPPLIERS ||--o{ PURCHASES : "tedarikçi"
    SUPPLIERS ||--o{ PROJECT_QUOTES : "teklif veren"
    SUPPLIERS ||--o{ CALIBRATION_RECORDS : "akredite laboratuvar / servis"

    MATERIALS ||--o{ STOCK_MOVEMENTS : "hareketler"
    MATERIALS ||--o{ PURCHASES : "satın alımlar"
    MATERIALS ||--o{ MAINTENANCE_USED_MATERIALS : "sarfiyat"
    MATERIALS ||--o{ FAULT_USED_MATERIALS : "sarfiyat"

    PROJECTS ||--o{ PROJECT_TASKS : "görevler"
    PROJECTS ||--o{ PROJECT_QUOTES : "teklifler"
    PROJECTS ||--o{ PROJECT_BUDGET_HISTORY : "bütçe geçmişi"
    PROJECTS ||--o{ PURCHASES : "proje harcamaları"

    CALIBRATION_RECORDS ||--o{ CALIBRATION_RECORD_ASSETS : "kapsanan varlıklar"
    CALIBRATION_RECORDS ||--o{ CALIBRATION_CERTIFICATES : "sertifikalar"
```

### Özel Veritabanı Nitelikleri
1. **Atomik Sayaç Sistemi**:
   ```sql
   CREATE OR REPLACE FUNCTION get_next_counter(kind_input TEXT)
   RETURNS INT AS $$
     UPDATE counters SET value = value + 1 WHERE kind = kind_input RETURNING value;
   $$ LANGUAGE sql;
   ```
   Bu mekanizma sayesinde bakım (`B00001`), arıza (`A00001`), muayene (`C00001`), dış bakım (`D00001`), kalibrasyon (`K00001`) ve proje (`P00001`) kodları eşzamanlı isteklerde dahi mükerrerlik olmadan ardışık üretilir.

2. **Atomik Satın Alma ve Stok Entegrasyonu**:
   Bir satın alma kaydedildiğinde (`POST /api/purchases`), `purchases` tablosuna kayıt atılır, `stock_movements` tablosuna `Giriş` kaydı eklenir, `materials.qty` güncellenir ve eğer bir ihtiyaç talebine bağlıysa `needs_list.status` değeri `Alındı` olarak işaretlenir. Herhangi bir adımda hata olursa tüm işlem geri alınır (`ROLLBACK`).

3. **Otomatik Varlık Durum Tetikleyicisi**:
   Bir varlıkta arıza açıldığında (`POST /api/faults`) varlık durumu otomatik olarak `Arızalı` yapılır. Arıza çözüldüğünde (`status = 'Tamamlandı'`) varlık durumu otomatik olarak tekrar `Aktif` statüsüne döner.

---

## 🚀 Kurulum ve Çalıştırma

### 1. Ön Gereksinimler
- [Node.js](https://nodejs.org/) v18.0.0 veya üzeri
- [PostgreSQL](https://www.postgresql.org/) v14.0 veya üzeri (veya Neon / Supabase / Railway gibi bir bulut PostgreSQL)

### 2. Bağımlılıkların Yüklenmesi
Konsolda `backend` dizinine gidin:
```bash
cd backend
npm install
```

### 3. Ortam Değişkenlerinin Yapılandırılması
`.env.example` dosyasını kopyalayarak `.env` dosyasını oluşturun:
```bash
cp .env.example .env
```
`.env` dosyasını açıp kendi bağlantı parametrelerinizi girin:
```ini
# PostgreSQL Veritabanı Bağlantı Adresi
DATABASE_URL=postgres://fabrika_user:sifre@localhost:5432/fabrika_bakim

# JWT Oturum İmzalama Anahtarı (Üretimde uzun ve rastgele bir anahtar kullanın)
JWT_SECRET=guvenli-ve-cok-gizli-rastgele-anahtar-dizgesi-2026

# Sunucu Portu
PORT=3001

# Yüklenen Dosyaların Tutulacağı Klasör
UPLOAD_DIR=./uploads

# (Opsiyonel) İzin verilen CORS adresleri (virgülle ayırarak)
# CORS_ORIGIN=http://localhost:3000,http://127.0.0.1:5500
```

### 4. Veritabanının Hazırlanması
Yerel PostgreSQL kullanıyorsanız ve otomatik rol/veritabanı oluşturmak isterseniz:
```bash
node scripts/setup-db.js
```
Ardından şemayı veritabanına uygulayın:
```bash
npm run db:migrate
```
> [!NOTE]
> `npm run db:migrate`, boş veritabanında `src/db/schema.sql` temel şemasını (`0001_initial`) uygular; mevcut veritabanında ise yalnızca bekleyen migration'ları çalıştırır. Durum: `npm run db:status`. Yeni şema değişiklikleri `src/db/migrations/` altına numaralı dosya olarak eklenir. Ayrıntılar: `DEPLOY.md`.

### 5. Sunucuyu Başlatma
- **Geliştirme Modunda (Otomatik Yeniden Başlatma)**:
  ```bash
  npm run dev
  ```
- **Üretim Modunda**:
  ```bash
  npm start
  ```
Sunucu başladığında şu çıktıyı görürsünüz:
```text
Fabrika Bakım API çalışıyor: http://localhost:3001
```

### 6. İlk Yönetici (Admin) Hesabının Oluşturulması
Uygulamayı ilk kez kurduğunuzda veritabanında henüz bir kullanıcı bulunmaz. İlk yöneticiyi oluşturmak için:
- **Tarayıcı Üzerinden**: `http://localhost:3001` adresini açtığınızda sistem otomatik olarak "İlk Yönetici Kurulumu" ekranına yönlendirir.
- **veya cURL ile**:
  ```bash
  curl -X POST http://localhost:3001/api/auth/first-admin \
    -H "Content-Type: application/json" \
    -d "{\"name\": \"Ahmet Yılmaz\", \"password\": \"GucluSifre123!\"}"
  ```

---

## 📱 PWA (Çevrimdışı / Mobil) Kullanımı

Uygulama tam teşekküllü bir **Progressive Web App**'tir:
1. **Masaüstünde (Chrome / Edge)**: Adres çubuğunun sağında beliren **"Yükle" (Install)** simgesine tıklayarak uygulamayı masaüstünüze bağımsız pencere olarak kurabilirsiniz.
2. **Mobilde (Android / iOS)**:
   - **Android Chrome**: Menüden **"Ana ekrana ekle"** seçeneğini kullanın.
   - **iOS Safari**: Paylaş butonuna basıp **"Ana Ekrana Ekle"** seçeneğini seçin.
3. **Önbellek ve Service Worker**: `sw.js` arka planda statik dosyaları (QR araçları ve yerel kütüphaneler dahil) önbelleğe alarak anında açılış hızı sağlar; `/api/*` ve `/uploads/*` isteklerini ise her zaman canlı sunucuya iletir.

### 🏷️ QR Etiket Üretimi ve Toplu Yazdırma

- **Tek varlık**: Varlıklar tablosundaki QR simgesi veya varlık kartındaki **QR Etiket** butonu ile etiketi önizleyin; **PNG İndir** ile görseli indirin ya da **Etiket Yazdır** ile yazdırın.
- **Toplu basım**: Varlıklar sekmesindeki **🏷️ QR Etiket** butonu, ekrandaki arama/grup/durum filtrelerine uyan varlıkları listeler. Seçiminizi yapıp A4 sayfaya 24'lük (3 sütun) etiket sayfası oluşturabilirsiniz. Yazdırma penceresinde **PDF olarak kaydet** seçeneği de kullanılabilir.
- **İş emri etiketi**: İş emri detayındaki **🏷️ QR Etiket** butonu, iş emri numarasını (`W00001`) içeren saha etiketi üretir.
- **QR içeriği**: Varlık için `${origin}/?asset=<varlık kodu>`, iş emri için `${origin}/?wo=<W numarası>` adresi kodlanır. Etiket, uygulamanın yayınlandığı adresi (ör. `https://bakim.firma.com`) taşıdığı için farklı bir alan adına geçildiğinde etiketlerin yeniden basılması gerekir.

### 📷 Kameradan QR Okutma

- Sağ alttaki **📷** düğmesi veya Varlıklar > **📷 QR Okut** ile tarayıcı açılır.
- Tarayıcı `BarcodeDetector` API'sini destekliyorsa onu, desteklemiyorsa yerel `jsQR` çözücüsünü kullanır. Kamera açılamazsa **fotoğraftan okut** veya **elle kod gir** yedekleri her zaman görünür.
- Okutulan varlık için **Bakım Gir**, **Arıza Bildir**, **İş Emri**, **Geçmiş** ve **QR Etiket** eylemleri tek ekranda sunulur. İş emri kodu okutulduğunda iş emri detayı açılır.
- **Kamera erişimi HTTPS veya localhost gerektirir.** Fabrika ağında uygulama `http://192.168.x.x:3001` gibi bir adresten açılıyorsa tarayıcı kamerayı engeller; bu durumda fotoğraftan okutma veya elle kod girişi kullanılabilir. Kalıcı saha kullanımı için HTTPS yayını önerilir.

### 📶 Minimal Çevrimdışı Kuyruk

- Bağlantı kesildiğinde **bakım kaydı oluşturma/güncelleme** ve **arıza bildirme/güncelleme** işlemleri `localStorage.cmms_offline_queue_v1` anahtarında saklanır ve arayüzde iyimser (optimistic) olarak gösterilir.
- Kayıtlar bağlantı geri geldiğinde otomatik gönderilir; üstteki senkronizasyon şeridinden **Detay**, **Dene** ve **Tümünü Gönder** ile elle de yönetilebilir. Başarılı gönderimden sonra veriler sunucudan yeniden yüklenir ve geçici kayıtlar gerçek kayıtlarla değiştirilir.
- **Sınırlar**: Dosya ekleri (FormData) kuyruğa alınmaz; çevrimdışı kayıtta ek seçildiyse kullanıcı uyarılır ve ekler bağlantı geldikten sonra kayda tekrar eklenmelidir. Yalnızca JSON gövdeli bakım/arıza uçları kuyruğa uygundur.
- **Çevrimdışı açılış**: Son başarılı veri yüklemesinin anlık görüntüsü `localStorage.cmms_db_snapshot_v1` anahtarında tutulur. Ağ yoksa oturum kapatılmaz; uygulama bu kopyayla açılır ve bağlantı gelince canlı senkronizasyon yeniden başlar.
- Service Worker `/api/*` yanıtlarını önbelleğe almadığı için bu mekanizma tam çevrimdışı çalışma değil, **iyimser kuyruk** yaklaşımıdır.

### 📸 Telefondan Fotoğraf Yükleme

- Bakım, arıza, muayene, dış bakım, kalibrasyon ve varlık ekranlarındaki görsel girişleri `capture="environment"` ve `multiple` ile telefon kamerasını açar; aynı anda birden fazla fotoğraf seçilebilir.
- 300 KB üzerindeki JPEG/PNG fotoğraflar yüklemeden önce tarayıcıda en fazla 1600 px boyutuna küçültülür ve JPEG kalitesi `0.82` olarak sıkıştırılır; böylece saha bağlantısında yükleme süresi ve depolama kullanımı azalır. SVG/GIF dosyalarına dokunulmaz.
- Her dosya için sunucudaki 100 MB sınırı geçerlidir; sınırı aşan dosyalar atlanır ve kullanıcıya bildirilir.

---

## 📡 REST API Referansı

Tüm korumalı uç noktalarda HTTP başlığı olarak `Authorization: Bearer <TOKEN>` gönderilmelidir.

### 1. Kimlik Doğrulama (`/api/auth`)
- `POST /api/auth/login`: `{ userId, password }` ile giriş yapar, JWT token döner.
- `POST /api/auth/first-admin`: Yalnızca sistemde hiç kullanıcı yokken ilk yöneticiyi kaydeder.
- `GET /api/auth/users`: Giriş ekranında gösterilmek üzere kullanıcı listesi (şifresiz) döner.

### 2. Kullanıcılar (`/api/users`)
- `GET /api/users`: Tüm kullanıcıları listeler.
- `GET /api/users/assignable`: Görev ve iş emri atanabilir personeli (`Yönetici`, `Bakımcı`, `Teknisyen`) döner.
- `POST /api/users` *(Yönetici)*: Yeni kullanıcı oluşturur (Yetkili roller: `Yönetici`, `Bakımcı`, `Teknisyen`, `Depo Sorumlusu`, `Operatör`).
- `PUT /api/users/:id`: Kullanıcı bilgisi veya şifresini günceller (Yöneticinin kendi rolünü düşürmesi ve son yöneticinin silinmesi engellidir).
- `DELETE /api/users/:id` *(Yönetici)*: Kullanıcıyı siler (kendi hesabını veya son yöneticiyi silemez).

### 3. Varlık Grupları (`/api/asset-groups`)
- `GET /api/asset-groups`: Grupları ve bakım periyotlarını listeler.
- `POST /api/asset-groups`: Yeni grup ve checklist şablonu tanımlar. `periodDays: 0` girilirse grup için otomatik bakım planlanmaz (varlıklar sıradaki bakım listelerinde görünmez); boş/geçersiz değerde varsayılan 30 gündür.
- `PUT /api/asset-groups/:id`: Grubu ve checklist sorularını günceller.
- `DELETE /api/asset-groups/:id` *(Yönetici)*: Grubu siler.

### 4. Varlıklar / Makineler (`/api/assets`)
- `GET /api/assets`: Varlıkları listeler (filtreler: `groupId`, `status`, `search`).
- `GET /api/assets/:id`: Varlık detayını, bağlı yedek parçalarını ve eklerini döner.
- `POST /api/assets`: Yeni varlık kartı oluşturur.
- `PUT /api/assets/:id`: Varlık kartını günceller.
- `DELETE /api/assets/:id` *(Yönetici)*: Varlığı siler.
- `POST /api/assets/:id/attachments`: Varlığa resim veya teknik PDF ekler (Multipart).
- `DELETE /api/assets/:id/attachments/:attId` *(Yönetici)*: Ekli dosyayı ve veritabanı kaydını siler.
- `PUT /api/assets/:id/spare-parts`: Varlığa yedek parça listesi atar.
- `GET /api/assets/:id/history`: Varlığın geçmiş bakım, arıza, muayene kayıtlarını ve toplam maliyetini döner.

### 5. Tedarikçiler (`/api/suppliers`)
- `GET /api/suppliers`: Tedarikçileri listeler (`q` ile firma, yetkili ve telefon araması).
- `POST /api/suppliers`: Yeni tedarikçi kaydeder.
- `PUT /api/suppliers/:id`: Tedarikçi bilgilerini günceller.
- `DELETE /api/suppliers/:id` *(Yönetici)*: Tedarikçi kaydını siler.

### 6. Malzemeler ve Stok (`/api/materials` & `/api/stock`)
- `GET /api/materials`: Stok kartlarını listeler (`?lowStock=true` ile kritik stok filtresi, `q` arama).
- `POST /api/materials`: Yeni malzeme kartı tanımlar.
- `PUT /api/materials/:id`: Malzeme bilgilerini günceller.
- `DELETE /api/materials/:id` *(Yönetici)*: Malzeme kartını siler.
- `POST /api/materials/:id/adjust`: Hızlı stok düzeltmesi yapar ve hareket günlüğü oluşturur.
- `GET /api/stock/summary`: Toplam malzeme sayısı, kritik stok adedi ve toplam envanter maliyetini döner.
- `GET /api/stock/movements`: Stok giriş/çıkış hareketlerini sayfalı ve filtreli (`materialId`, `type`, `q`, `startDate`, `endDate`) listeler.
- `POST /api/stock/movements`: Atomik stok hareketi kaydeder (Stok yetersizliğinde negatif bakiye engellenir ve `409 Conflict` döner).
- `DELETE /api/stock/movements/:id` *(Yönetici)*: Stok hareketini siler ve malzeme miktarını ters işlemle otomatik düzeltir.

### 7. İhtiyaç Listesi (`/api/needs-list`)
- `GET /api/needs-list`: Talepleri listeler (`?includeAuto=true` kritik stokları da sanal talep olarak döner).
- `POST /api/needs-list`: Manuel malzeme talebi oluşturur.
- `PUT /api/needs-list/:id`: Talep durumunu (`Beklemede`, `Sipariş Verildi`, `Alındı`) günceller.
- `DELETE /api/needs-list/:id` *(Yönetici)*: Talep kaydını siler.

### 8. Satın Alma (`/api/purchases`)
- `GET /api/purchases`: Satın alma geçmişini listeler.
- `POST /api/purchases`: Yeni alım kaydeder; **stoku otomatik artırır** ve talebi karşılar.
- `DELETE /api/purchases/:id` *(Yönetici)*: Alımı siler ve stoku eski haline düşer.

### 9. Bakım Kayıtları (`/api/maintenance`)
- `GET /api/maintenance`: Bakımları listeler (`assetId`, `groupId`, `type`, `startDate`, `endDate`, `q`).
- `GET /api/maintenance/:id`: Bakım detayını, kontrol listesi sonuçlarını ve kullanılan parçaları döner.
- `POST /api/maintenance`: Yeni bakım kaydeder (`Bxxxxx`), kullanılan parçaları **stoktan düşer** ve makinenin son bakım tarihini günceller. `workOrderId` gönderilirse ilgili iş emri atomik olarak **Tamamlandı** yapılır ve kayıtla bağlanır.
- `PUT /api/maintenance/:id`: Bakım kaydını günceller.
- `DELETE /api/maintenance/:id` *(Yönetici)*: Bakım kaydını siler; bağlı iş emri varsa yeniden açılır.

### 9b. İş Emirleri (`/api/work-orders`)
- `GET /api/work-orders`: Filtreli liste (`status`, `assignedTo=me|unassigned|<uuid>`, `assetId`, `groupId`, `criticality`, `type`, `priority`, `from`, `to`, `q`).
- `GET /api/work-orders/stats`: Panel sayaçları (açık, benim, geciken, planlandı, atandı, devam ediyor, tamamlandı, iptal, atanmamış).
- `GET /api/work-orders/:id`: Detay + durum geçmişi (`work_order_events`).
- `POST /api/work-orders`: Manuel iş emri açar (`Wxxxxx`). Öncelik verilmezse varlık kritikliğinden türetilir (A → Yüksek, B → Orta, C → Düşük). Aynı varlık + tipte açık iş emri varsa `409`.
- `PUT /api/work-orders/:id`: Plan, tip, öncelik, atama, kontrol listesi ve not güncellemesi.
- `PATCH /api/work-orders/:id/assign`: Yeniden atama (atanınca durum `Atandı` olur).
- `PATCH /api/work-orders/:id/status`: `Planlandı → Atandı → Devam Ediyor → Tamamlandı / İptal` geçişleri (geçersiz geçiş `400`, sahiplenilmemiş işte `403`).
- `POST /api/work-orders/:id/postpone`: Erteleme; `postponedCount` artar, `lastPostponedAt` yazılır.
- `POST /api/work-orders/generate` *(Yönetici)*: Vadesi yaklaşan/geçmiş varlıklar için toplu üretim (`horizonDays`, varsayılan 7). Mükerrer kayıt açmaz.
- `DELETE /api/work-orders/:id` *(Yönetici)*: İş emrini ve durum geçmişini siler.

### 9c. Raporlama ve Analitik (`/api/reports`)
Tüm uçlar `requireAuth` + `Yönetici`/`Teknisyen` rolü ister. `from`/`to` (`YYYY-MM-DD`) verilmezse son 30 gün kullanılır; geçersiz veya 5 yıldan uzun aralık `400` döner. Hesaplamalar sunucu tarafında yapılır.
- `GET /api/reports/summary`: İş emri sayaçları (toplam, tamamlanan, iptal, açık, geciken, zamanında/geciken tamamlama, ertelenen, şu an açık/geciken/atanmamış), MTTR (ortalama onarım saati) ve uyum oranı; arıza sayaçları, MTBF, ortalama çözüm süresi; bakım/muayene/dış bakım/kalibrasyon/satın alma sayıları; varlık ve kritiklik dağılımı; kategori bazında maliyet toplamı.
- `GET /api/reports/trend?bucket=month|week`: Dönem bazında açılan iş emri, tamamlanan, arıza, bakım ve toplam maliyet. Boş dönemler `generate_series` ile sıfır olarak doldurulur.
- `GET /api/reports/assets?limit=N`: En çok arızalanan (`topFaults`) ve en maliyetli (`topCost`) varlıklar; kritiklik, arıza, bakım, iş emri ve toplam maliyet (arıza/bakım işçilik + parça).
- `GET /api/reports/technicians`: Teknisyen bazında atanan, tamamlanan, açık, geciken iş emri, ortalama onarım süresi ve erteleme sayısı.
- `GET /api/reports/compliance`: Genel ve varlık grubu bazında uyum oranı (`completed_at::date <= COALESCE(due_date, planned_date)`).
- Ölçüm notları: MTTR `completed_at - started_at` saat ortalaması; MTBF aynı varlığın ardışık arızaları arasındaki gün ortalaması; çözüm tarihi bildirim tarihinden önce olan bozuk kayıtlar ortalama çözüm süresinden çıkarılır ve `invalidDates` olarak raporlanır.

### 9d. Bildirimler (`/api/notifications`)
Tüm uçlar `requireAuth` + `Yönetici` rolü ister. Ayarlar `notification_settings` (tek satır), gönderim kuyruğu `notification_outbox` tablosunda tutulur. SMTP şifresi ve webhook tokenları API yanıtlarında maskelenir; boş gönderilirse kayıtlı değer korunur.
- `GET /api/notifications/settings` / `PUT /api/notifications/settings`: SMTP, kanal webhook'ları, alıcı rolleri, kurallar (vade penceresi/kanal), Türkçe şablonlar ve özet ayarları.
- `GET /api/notifications/status`: kanal hazırlığı, bekleyen/hatalı kuyruk ve son gönderim/tarama zamanı.
- `GET /api/notifications/outbox?status=&kind=&q=&limit=&offset=`: gönderim geçmişi (sayfalı).
- `POST /api/notifications/outbox/:id/retry`: başarısız kaydı sıfırlayıp yeniden kuyruğa alır.
- `DELETE /api/notifications/outbox/:id`: geçmiş kaydını siler.
- `POST /api/notifications/test-email`: SMTP bağlantısını doğrulayıp test e-postası gönderir.
- `POST /api/notifications/scan`: kuralları tarar; `{ "process": false }` ile yalnızca kuyruğa yazar.
- `POST /api/notifications/process`: bekleyen kuyruğu gönderir.
- `POST /api/notifications/summary`: `{ "type": "daily"|"weekly" }` özetini hemen gönderir.
- Zamanlayıcı (`src/jobs/notification-scheduler.js`) her dakika kuyruğu işler; günlük tarama ve özet saatleri ayarlardan okunur. `NODE_ENV=test` veya `DISABLE_NOTIFICATION_CRON=1` iken çalışmaz. Aynı olay + gün + alıcı için `dedupe_key` benzersiz indeksi mükerrer gönderimi engeller; başarısız gönderimler en fazla 3 kez artan aralıkla denenir.

### 10. Arıza Kayıtları (`/api/faults`)
- `GET /api/faults`: Arıza kayıtlarını listeler (`status`, `priority`, `assetId`, `q`).
- `GET /api/faults/:id`: Arıza detayını, kullanılan parçaları ve fotoğrafları döner.
- `POST /api/faults`: Arıza kaydı açar (`Axxxxx`), makineyi **'Arızalı'** yapar.
- `PUT /api/faults/:id`: Arıza durumunu günceller; tamamlandığında makineyi **'Aktif'** yapar ve parçaları stoktan düşer.
- `POST /api/faults/:id/attachments`: Arıza fotoğrafı/raporu yükler.
- `DELETE /api/faults/:id` *(Yönetici)*: Arıza kaydını siler.

### 11. Muayene ve Dış Bakım (`/api/inspections` & `/api/ext-maintenance`)
- `GET /api/inspections` / `GET /api/ext-maintenance`: Kayıtları listeler.
- `POST /api/inspections` / `POST /api/ext-maintenance`: Yeni kayıt açar (`Cxxxxx` / `Dxxxxx`), gruptaki tüm varlıkların yasal/servis tarihlerini günceller.
- `PUT /api/inspections/:id` / `PUT /api/ext-maintenance/:id`: Kaydı günceller.
- `DELETE /api/inspections/:id` *(Yönetici)* / `DELETE /api/ext-maintenance/:id` *(Yönetici)*: Kaydı siler.
- `POST /api/inspections/:id/certificates`: Muayene raporu/sertifikası yükler.
- `POST /api/ext-maintenance/:id/certificates`: Servis formu/fatura yükler.

### 12. Kalibrasyonlar (`/api/calibrations`)
- `GET /api/calibrations`: Kalibrasyon geçmişini sayfalı listeler (`groupId`, `assetId`, `contractor`, `startDate`, `endDate`, `q`).
- `GET /api/calibrations/:id`: Kalibrasyon detayını, kalibre edilen cihaz listesini ve sertifikaları döner.
- `POST /api/calibrations`: Yeni kalibrasyon kaydı açar (`Kxxxxx`), seçilen varlıkların son kalibrasyon tarihlerini atomik olarak günceller.
- `PUT /api/calibrations/:id`: Kalibrasyon kaydını ve bağlı varlıkları günceller.
- `DELETE /api/calibrations/:id` *(Yönetici)*: Kalibrasyon kaydını ve diskteki sertifika dosyalarını siler.
- `POST /api/calibrations/:id/certificates`: Kalibrasyon sertifikası, test raporu veya web linki ekler.
- `DELETE /api/calibrations/:id/certificates/:certId` *(Yönetici)*: İlgili sertifikayı siler.

### 13. Projeler (`/api/projects`)
- `GET /api/projects`: Projeleri ve bütçe/harcama oranlarını listeler.
- `POST /api/projects`: Yeni proje tanımlar (`Pxxxxx`).
- `PUT /api/projects/:id`: Proje detaylarını ve durumunu günceller.
- `DELETE /api/projects/:id` *(Yönetici)*: Proje kaydını siler.
- `POST /api/projects/:id/tasks`: Projeye görev ekler.
- `POST /api/projects/:id/quotes`: Projeye tedarikçi teklifi ve dosya ekler.
- `POST /api/projects/:id/budget-history`: Bütçe revizyon kaydı ekler.
- `POST /api/projects/:id/progress-logs`: İlerleme notu düşer.

### 14. Sistem ve Baskı Ayarları (`/api/settings`)
- `GET /api/settings`: Şirket adı, logo ve yazdırma kurallarını döner.
- `PUT /api/settings`: Ayarları günceller.
- `POST /api/settings/logo`: Kurumsal logo görseli yükler.

### 15. Denetim İzi / Audit Logs (`/api/audit-logs`)
- `GET /api/audit-logs` *(Yönetici)*: Sistem genelinde gerçekleşen tüm kritik işlemleri (kullanıcı oluşturma/silme, stok hareketleri, bakım & arıza açma/kapama, giriş/çıkış vb.) zaman damgası, kullanıcı, IP adresi ve işlem detayıyla sayfalı olarak döner. Filtreler: `entityType`, `action`, `userId`, `startDate`, `endDate`, `q` (serbest metin), `limit`, `offset`.
- `GET /api/audit-logs/meta` *(Yönetici)*: Arayüz filtreleri için mevcut kayıt türlerini ve işlemleri, ayrıca toplam / son 24 saat / başarısız giriş / son 7 gün silme özetlerini döner.
- Arayüzde **Ayarlar > Denetim İzi** sekmesinden filtrelenebilir, sayfalanabilir ve CSV olarak indirilebilir. Kayıtlar uygulama üzerinden silinemez; saklama süresi `AUDIT_RETENTION_DAYS` (varsayılan 365 gün) ile yönetilir.

> [!NOTE]
> **Sayfalama & Başlık Standardı**: Tüm liste uç noktaları (`/api/maintenance`, `/api/faults`, `/api/stock/movements`, `/api/audit-logs` vb.) sayfalama sınırlarını zorunlu kılar (varsayılan: 50, maksimum: 200). İstemciye toplam kayıt adedi ve sayfalama verileri `X-Total-Count`, `X-Limit` ve `X-Offset` HTTP başlıklarıyla döner.

---

## 🔒 Güvenlik ve Performans Önlemleri

- **Merkezi Denetim İzi (Audit Logging)**: Kullanıcı yönetimi, oturum açma/çıkma, stok düzeltmeleri, bakım, arıza, varlık, malzeme, tedarikçi, muayene, dış bakım, kalibrasyon, ihtiyaç listesi ve sistem ayarları değişiklikleri `audit_logs` tablosuna IP adresi ve işlem detayları ile kaydedilir. Başarısız giriş denemeleri de (`LOGIN_FAILED`) şifre saklanmadan izlenir.
- **Denetim İzi Arayüzü ve Saklama**: Denetim kayıtları **Ayarlar > Denetim İzi** sekmesinden yalnızca yöneticiler tarafından filtrelenip CSV indirilebilir; uygulama üzerinden silinemez. `AUDIT_RETENTION_DAYS` ile belirtilen günden eski kayıtlar günlük olarak temizlenir (varsayılan 365 gün, `0` ile kapalı).
- **Şifre Politikası**: En az 8 karakter, en az bir harf ve bir rakam zorunludur; yaygın/zayıf şifreler, kullanıcı adını içeren şifreler ve 72 baytı aşan (bcrypt sınırı) şifreler reddedilir. Kullanıcı oluşturma, şifre güncelleme ve ilk yönetici kurulumunda uygulanır.
- **Rol Yetki Koruması (RBAC Enforcement)**: Yetkisiz rol atamaları (`SuperAdmin` vb. sahte roller) reddedilir. Yöneticinin kendi rolünü düşürerek yetkisiz kalması veya sistemdeki tek yöneticinin silinmesi engellenmiştir.
- **Katı Yönetici Silme Yetkisi (Strict Deletion RBAC)**: Tüm modüllerdeki silme (`DELETE`) uç noktaları yalnızca `Yönetici` rolüne tahsis edilmiştir. Teknisyen, Depo Sorumlusu veya yetkisiz kullanıcıların silme girişimleri `403 Forbidden` ile reddedilir. Dış anahtar (`23503`) ilişkileri ve kaskat/set-null kuralları tam veri bütünlüğü sağlayacak şekilde yapılandırılmıştır.
- **Stok Bakiye Koruması**: Mevcut stok miktarını aşan çıkış hareketleri `409 Conflict` hatası ile reddedilir; negatif stok bakiyeleri engellenir.
- **Türkçe Karakter Uyumlu Genişletilmiş Malzeme Arama**: Malzeme ve sarfiyat seçimlerinde Türkçe karakter duyarlı (`İ/i`, `I/ı`, `Ş/ş`, `Ğ/ğ`, `Ü/ü`, `Ö/ö`, `Ç/ç`) normalizasyon (`trNormalize`) kullanılır; yapay sonuç sınırlamaları kaldırılarak 2500+ envanter kalemi arasında anlık arama desteklenir.
- **Helmet Güvenlik Başlıkları**: X-Content-Type-Options, Strict-Transport-Security ve özel Content-Security-Policy (CSP) direktifleri uygulanmıştır.
- **Hız Sınırlama (Rate Limiting)**:
  - Genel API için 15 dakikada en fazla 300 istek (üretim modu).
  - Giriş uç noktaları (`/api/auth/login`, `/api/auth/first-admin`) için 15 dakikada en fazla 20 deneme (kaba kuvvet koruması).
- **Zararlı Dosya Koruması**:
  - Yalnızca geçerli resim (`image/jpeg`, `image/png`, `image/webp`) ve belgeler (`application/pdf`) kabul edilir. `.exe`, `.sh`, `.php` gibi çalıştırılabilir dosyalar reddedilir.
  - Path Traversal ataklarına karşı `path.basename` ve `path.resolve` koruması uygulanmıştır.
- **SQL Injection Engelleme**: Tüm veritabanı sorguları parametrik (`$1`, `$2`...) `pg.Pool` mekanizması ile çalıştırılır.
- **Güvenli Sorgu Üretimi (URLSearchParams)**: `api-client.js` katmanında tüm filtreleme ve sayfalama parametreleri `URLSearchParams` standardı ile serialize edilir; bozuk veya tehlikeli sorgu string'leri engellenir.
- **Seçici / Modüler Arayüz Senkronizasyonu**: Arayüzde bir CRUD işlemi tamamlandığında tüm veritabanını (14 paralel istek) yeniden yüklemek yerine yalnızca ilgili modüle ait scoped reload fonksiyonu (`reloadMaterials`, `reloadMaintenance`, `reloadFaults` vb.) çalıştırılır.
- **Dış Bağlantı ve URL Güvenliği**: Arayüzdeki tüm harici bağlantılar ve pencere açma işlemleri `rel="noopener noreferrer"` ve `safeUrl()` protokol filtresi (`http:`, `https:` harici şemaları engelleyen) ile korunur.
- **Zarif Kapatma (Graceful Shutdown)**: `SIGTERM` ve `SIGINT` sinyalleri yakalanarak açık HTTP istekleri ve veritabanı havuzu bağlantıları veri kaybı olmadan temiz bir şekilde kapatılır.

---

## 🧪 Testler ve Kalite Doğrulama

Backend, harici bir test kütüphanesine ihtiyaç duymadan Node.js yerleşik test koşucusu (`node:test`) ve `assert/strict` ile kapsamlı şekilde test edilmiştir.

### Testleri Çalıştırma:
```bash
cd backend
npm test
```
> [!NOTE]
> `npm test`, izole bir `<veritabanı>_test` veritabanı oluşturur (yoksa), migration'ları uygular ve testleri 3101 portunda çalıştırır. Geliştirme/üretim veritabanına yazmaz. Ayrıntılar: `DEPLOY.md`.

### Test Kapsamı (17 Test Dosyası / 20 Paket / 163 Test Senaryosu):
1. `01_auth_users.test.js`: Giriş, JWT imzalama, yetkisiz erişim kontrolü, kullanıcı CRUD işlemleri.
2. `02_assets_groups.test.js`: Varlık grupları, makine kartları, dosya ekleri, yedek parça ilişkileri.
3. `03_materials_stock_purchases.test.js`: Stok kartları, kritik stok tespiti, atomik satın alma ve stok hareketi.
4. `04_maintenance_faults.test.js`: Bakım kaydı, arıza bildirme, otomatik 'Arızalı' durumu ve parça sarfiyatı.
5. `05_inspections_extmaint.test.js`: Çoklu varlık muayeneleri, dış bakım ve sertifika yönetimi.
6. `06_projects_settings.test.js`: Proje görevleri, teklif yükleme, bütçe revizyonu ve sistem ayarları.
7. `07_security_static.test.js`: PWA manifest/sw doğrulaması, Helmet başlıkları, zararlı dosya yükleme engelleme, QR araçları/vendor kütüphaneleri ve mobil `capture` girişlerinin statik doğrulaması.
8. `08_p1_features.test.js`: Merkezi denetim izi (audit logging), sayfalama sınırları ve HTTP başlıkları, rol whitelist/self-demotion koruması, stok yetersizliği 409 yönetimi.
9. `09_calibration_stock_del_fault_bulk.test.js`: Kalibrasyon modülü uçtan uca akışı, `Kxxxxx` sayacı, sertifika yönetimi, stok hareketi silme ve bakiye geri alma, toplu arıza durum güncellemeleri.
10. `10_admin_delete_permissions.test.js`: Tüm sistem modüllerinde (varlık, grup, malzeme, tedarikçi, bakım, arıza, muayene, dış bakım, kalibrasyon, proje vb.) yönetici silme yetkisi ve yetkisiz kullanıcıların silme girişimlerinin 403 ile engellenmesi.
11. `11_fault_bulk_dates_and_status.test.js`: Toplu arıza içe aktarımında Türkçe tarih formatları ve Açık/Tamamlandı durum ayrımı.
12. `12_realtime_sync.test.js`: SSE ve versiyon yoklaması ile çoklu cihaz canlı senkronizasyonu.
13. `13_fault_approval_notifications.test.js`: Yeni arıza onay bildirimleri, karar akışı ve bildirim yayını.
14. `14_work_orders.test.js`: İş emri yaşam döngüsü — `W` sayacı, otomatik öncelik, mükerrer açık iş engeli, atama/başlatma/erteleme, geciken filtre, bakım formuyla tamamlama ve bağlama, yeniden açma, silme yetkisi ve otomatik üretim.
15. `15_reports.test.js`: Raporlama uçları — oturum/rol koruması (401/403), varsayılan 30 gün aralığı ve geçersiz aralık 400, özet KPI'ları, aylık/haftalık trend, varlık arıza ve maliyet sıralamaları, aralık dışı filtreleme, limit sınırı, teknisyen iş yükü ve grup uyum oranı.
16. `16_notifications.test.js`: Bildirim ayarları ve maskeleme, rol koruması (403), kullanıcı e-posta/telefon doğrulaması ve benzersizlik, SMTP doğrulama hataları, kritik stok taraması, şablon değişkenleri, mükerrer engeli, outbox listeleme/yeniden deneme/silme ve özet alıcı kontrolleri.
17. `17_audit_security.test.js`: P4 güvenlik ve denetim izi — başarılı/başarısız giriş kayıtları, şifre politikası, tedarikçi/varlık grubu/ayarlar otomatik denetim kayıtları, meta ve özet uç noktası, rol koruması, gün sonunu kapsayan tarih filtresi, serbest metin arama ve saklama süresi yardımcıları.

---

## 🌐 Üretim (Production) ve Dağıtım Rehberi

### 1. PM2 ile Süreç Yönetimi
Uygulamanın sunucuda arka planda kesintisiz çalışması ve çökmelerde otomatik yeniden başlaması için [PM2](https://pm2.keymetrics.io/) önerilir:
```bash
npm install -g pm2
cd backend
pm2 start src/server.js --name "fabrika-bakim"
pm2 save
pm2 startup
```

### 2. Nginx Ters Vekil (Reverse Proxy) Yapılandırması
Örnek `/etc/nginx/sites-available/fabrika-bakim` dosyası:
```nginx
server {
    listen 80;
    server_name bakim.fabrikaniz.com;

    client_max_body_size 15M;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
SSL sertifikası için:
```bash
sudo certbot --nginx -d bakim.fabrikaniz.com
```

### 3. Yedekleme ve Geri Yükleme
Günlük yedekler uygulama içinden **Ayarlar > 💾 Yedek** sekmesinden yönetilir:
- Veritabanı `pg_dump` (custom `.dump`) ve isteğe bağlı yüklenen dosyalar `tar.gz` olarak seçilen klasöre yazılır.
- Günlük otomatik yedek saati, saklama süresi ve en fazla yedek sayısı ayarlanır; eski yedekler otomatik silinir.
- Aynı ekrandan yedek indirilebilir, silinebilir ve onay alınarak geri yüklenebilir (öncesinde güvenlik yedeği alınır).
- Ayarlardaki klasör yazılamıyorsa (taşınmış proje, bağlı olmayan disk, yetki sorunu) sistem otomatik olarak `backend/backups` klasörüne geçer.

Yedeklerin sunucu dışına (NAS, S3, başka disk) kopyalanması önerilir. Uygulamaya erişilemediği felaket durumları için CLI yedekleme/geri yükleme adımları `DEPLOY.md` içindedir.

---

## 📄 Lisans

Bu proje kurum içi endüstriyel kullanım amacıyla geliştirilmiştir. Tüm hakları saklıdır.
