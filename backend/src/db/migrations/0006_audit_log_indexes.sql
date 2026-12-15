-- Denetim günlüğü sorgularını hızlandıran indeksler.
-- Arayüz varsayılan olarak created_at DESC sıralar; filtreler action, user_id
-- ve tarih aralığı üzerinden çalışır. Saklama temizliği de created_at kullanır.

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action
  ON audit_logs (action);

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created
  ON audit_logs (user_id, created_at DESC);
