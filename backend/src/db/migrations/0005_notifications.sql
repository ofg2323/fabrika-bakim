-- P2: Bildirim altyapısı
--
-- Bu migration:
--   1) Kullanıcılara e-posta ve telefon alanları ekler,
--   2) bildirim ayarlarını (SMTP, kurallar, şablonlar, özet) tek satırda tutar,
--   3) gönderim kuyruğunu ve gönderim geçmişini (notification_outbox) kurar.
--
-- Kuyruk kaydı; kanal (email/sms/whatsapp), alıcı, konu, gövde, durum,
-- deneme sayısı ve hata bilgisini saklar. Mükerrer bildirimler dedupe_key
-- üzerindeki benzersiz indeks ile engellenir.

-- 1) Kullanıcı iletişim bilgileri -------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower
  ON users (lower(email)) WHERE email IS NOT NULL AND email <> '';

-- 2) Bildirim ayarları -------------------------------------------------------
CREATE TABLE IF NOT EXISTS notification_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT false,
  smtp JSONB NOT NULL DEFAULT '{}'::jsonb,
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  templates JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  audience JSONB NOT NULL DEFAULT '{}'::jsonb,
  channels JSONB NOT NULL DEFAULT '{}'::jsonb,
  scan_time TEXT NOT NULL DEFAULT '07:30',
  last_scan_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO notification_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- 3) Gönderim kuyruğu / geçmişi ---------------------------------------------
CREATE TABLE IF NOT EXISTS notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'email'
    CHECK (channel IN ('email', 'sms', 'whatsapp')),
  recipient TEXT NOT NULL,
  recipient_name TEXT,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  entity_type TEXT,
  entity_id UUID,
  dedupe_key TEXT,
  status TEXT NOT NULL DEFAULT 'Bekliyor'
    CHECK (status IN ('Bekliyor', 'Gönderildi', 'Hata', 'İptal')),
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  last_error TEXT,
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Aynı olay + gün için ikinci kez bildirim üretilmesini engeller.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_outbox_dedupe
  ON notification_outbox (dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_outbox_due
  ON notification_outbox (status, scheduled_at);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_created
  ON notification_outbox (created_at DESC);
