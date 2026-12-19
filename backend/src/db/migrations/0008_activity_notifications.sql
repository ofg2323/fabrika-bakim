-- P6: Yönetici kullanıcı hareketi bildirimleri
--
-- Kullanıcıların modüllerde yaptığı başarılı değişiklikler (ekleme, güncelleme,
-- silme; örn. arıza kapatma, bakım tamamlama) yönetici bildirim ekranında
-- listelenmek ve canlı olarak iletilmek üzere bu tabloya yazılır.

CREATE TABLE IF NOT EXISTS activity_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID,
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  module TEXT NOT NULL DEFAULT 'system',
  module_label TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT,
  action TEXT NOT NULL DEFAULT 'UPDATE',
  kind TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activity_notifications_created
  ON activity_notifications (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_notifications_unread
  ON activity_notifications (created_at DESC)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_activity_notifications_actor
  ON activity_notifications (actor_id);
