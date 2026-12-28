-- Stockroom Inventory (Step 21 Capstone) — 3NF Multi-Tenant Schema with Forced RLS
-- Every business table carries organization_id and enforces composite foreign keys
-- plus Row-Level Security bound to NULLIF(current_setting('app.tenant_id', true), '').

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  name TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  lead_time_days INTEGER NOT NULL CHECK (lead_time_days >= 0 AND lead_time_days <= 180),
  payment_terms TEXT NOT NULL DEFAULT 'Net 30',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, name)
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'unit',
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  stock_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
  reorder_point INTEGER NOT NULL DEFAULT 20 CHECK (reorder_point >= 0),
  reorder_qty INTEGER NOT NULL DEFAULT 50 CHECK (reorder_qty > 0),
  default_supplier_id TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, sku),
  FOREIGN KEY (organization_id, default_supplier_id)
    REFERENCES suppliers (organization_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('receipt', 'issue', 'adjustment', 'return')),
  quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
  reference_id TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products (organization_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  po_number TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_approval', 'approved', 'received', 'cancelled')),
  total_cost NUMERIC(12, 2) NOT NULL CHECK (total_cost >= 0),
  expected_date DATE NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, po_number),
  FOREIGN KEY (organization_id, supplier_id)
    REFERENCES suppliers (organization_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  line_total NUMERIC(12, 2) NOT NULL CHECK (line_total >= 0),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, po_id)
    REFERENCES purchase_orders (organization_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES products (organization_id, id)
    ON DELETE RESTRICT
);

-- Extra #2: Per-company reorder playbook (Skills over MCP)
CREATE TABLE IF NOT EXISTS company_reorder_playbooks (
  organization_id TEXT PRIMARY KEY,
  content_md TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Extra #3: Events (subscriptions + transactional outbox)
CREATE TABLE IF NOT EXISTS event_subscriptions (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  event_types TEXT[] NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('poll', 'webhook')),
  webhook_url TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, id)
);

CREATE TABLE IF NOT EXISTS event_outbox (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('stock.low', 'po.approved', 'delivery.received')),
  payload JSONB NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'recorded',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, id)
);

-- Indexes for common tenant-scoped queries
CREATE INDEX IF NOT EXISTS idx_products_org_low ON products (organization_id, stock_on_hand, reorder_point);
CREATE INDEX IF NOT EXISTS idx_movements_org_created ON stock_movements (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_org_status ON purchase_orders (organization_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_outbox_org_created ON event_outbox (organization_id, created_at DESC);

-- Forced Row-Level Security on every table (bound to app.tenant_id)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'suppliers',
    'products',
    'stock_movements',
    'purchase_orders',
    'purchase_order_items',
    'company_reorder_playbooks',
    'event_subscriptions',
    'event_outbox'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I USING (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK (organization_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      tbl,
      tbl
    );
    EXECUTE format('REVOKE TRUNCATE ON TABLE %I FROM PUBLIC', tbl);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
      EXECUTE format('REVOKE TRUNCATE ON TABLE %I FROM stockroom_connector', tbl);
    END IF;
  END LOOP;
END $$;
