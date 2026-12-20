-- Yüklenen belge ve fotoğrafların dosya sistemine bağımlı kalmadan
-- veritabanında saklanması (farklı bilgisayarlarda görünür, güncellemelerde kaybolmaz).

CREATE TABLE IF NOT EXISTS uploaded_files (
  storage_key TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  original_name TEXT,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
