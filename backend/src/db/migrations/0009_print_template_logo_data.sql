-- Kurumsal logonun dosya sistemine bağımlı kalmadan veritabanında saklanması.
-- Böylece logo farklı bilgisayarlardan erişilebilir ve uygulama güncellemelerinde
-- sunucudaki uploads klasörü değişse/yenilense bile kaybolmaz.

ALTER TABLE print_template
  ADD COLUMN IF NOT EXISTS logo_data BYTEA,
  ADD COLUMN IF NOT EXISTS logo_mime TEXT,
  ADD COLUMN IF NOT EXISTS logo_updated_at TIMESTAMPTZ;
