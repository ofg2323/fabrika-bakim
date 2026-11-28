-- Ayarlar > Yedek sekmesinin yapılandırmasını saklar.
-- Yalnızca ek kolondur; mevcut veri etkilenmez.
ALTER TABLE print_template
  ADD COLUMN IF NOT EXISTS backup_settings JSONB DEFAULT '{}'::jsonb;
