-- P1: İş emri yaşam döngüsü ve varlık kritikliği
--
-- Bu migration:
--   1) assets.criticality (A/B/C) alanını ekler,
--   2) planlama/atama/başlatma/tamamlama akışını tutan work_orders tablosunu kurar,
--   3) her durum değişikliğini izleyen work_order_events tablosunu ekler.
--
-- Mevcut bakım kayıtları (maintenance_records) "tamamlanmış iş" geçmişi olarak
-- kalır; work_orders ise açık işlerin planı ve yürütmesidir.

-- 1) Varlık kritikliği -------------------------------------------------------
ALTER TABLE assets
  ADD COLUMN IF NOT EXISTS criticality TEXT NOT NULL DEFAULT 'B';

DO $$
BEGIN
  ALTER TABLE assets
    ADD CONSTRAINT assets_criticality_check CHECK (criticality IN ('A', 'B', 'C'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_assets_criticality ON assets (criticality);

-- 2) İş emirleri -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS work_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_no TEXT UNIQUE,
  asset_id UUID NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'Periyodik'
    CHECK (type IN ('Periyodik', 'Arıza Sonrası', 'Kestirimci', 'Genel/Diğer')),
  status TEXT NOT NULL DEFAULT 'Planlandı'
    CHECK (status IN ('Planlandı', 'Atandı', 'Devam Ediyor', 'Tamamlandı', 'İptal')),
  priority TEXT NOT NULL DEFAULT 'Orta'
    CHECK (priority IN ('Düşük', 'Orta', 'Yüksek', 'Kritik')),
  source TEXT NOT NULL DEFAULT 'Manuel'
    CHECK (source IN ('Manuel', 'Otomatik')),
  assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  planned_date DATE NOT NULL,
  due_date DATE,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  postponed_count INT NOT NULL DEFAULT 0,
  last_postponed_at TIMESTAMPTZ,
  checklist JSONB NOT NULL DEFAULT '[]',
  checklist_results JSONB NOT NULL DEFAULT '[]',
  notes TEXT,
  maintenance_record_id UUID REFERENCES maintenance_records(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_work_orders_status ON work_orders (status);
CREATE INDEX IF NOT EXISTS idx_work_orders_assigned ON work_orders (assigned_to);
CREATE INDEX IF NOT EXISTS idx_work_orders_planned ON work_orders (planned_date);
CREATE INDEX IF NOT EXISTS idx_work_orders_asset ON work_orders (asset_id);

-- Aynı varlık + tipte aynı anda birden fazla açık iş emri oluşmasını engeller.
-- (Otomatik üretimin mükerrer kayıt açmasını da veritabanı seviyesinde garanti eder.)
CREATE UNIQUE INDEX IF NOT EXISTS uq_work_orders_open_asset_type
  ON work_orders (asset_id, type)
  WHERE status IN ('Planlandı', 'Atandı', 'Devam Ediyor');

-- 3) Durum geçmişi -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS work_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id UUID NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT,
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_work_order_events_wo
  ON work_order_events (work_order_id, created_at DESC);
