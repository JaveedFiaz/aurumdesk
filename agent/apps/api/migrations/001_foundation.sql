-- Foundation schema. Money, prices and volumes are NUMERIC, never floating point.
-- The environment checks allow only PAPER and DEMO: the database itself refuses live records.

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: records are permanent', TG_OP, TG_TABLE_NAME;
END $$;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('OWNER','TRADER','VIEWER')),
  disabled_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_key ON users (lower(username));

CREATE TABLE sessions (
  token_hash   bytea PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Exactly one row. Defaults are the safest state.
CREATE TABLE settings (
  id                  boolean PRIMARY KEY DEFAULT true CHECK (id),
  mode                text NOT NULL DEFAULT 'MONITORING' CHECK (mode IN ('MONITORING','DEMO_AUTO')),
  monitoring_enabled  boolean NOT NULL DEFAULT true,
  new_trading_enabled boolean NOT NULL DEFAULT false,
  emergency_stop      boolean NOT NULL DEFAULT false,
  risk                jsonb NOT NULL,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (emergency_stop AND new_trading_enabled))
);

CREATE TABLE integrations (
  id                    text PRIMARY KEY CHECK (id IN ('YOUTUBE','TELEGRAM','WHATSAPP','EXNESS')),
  status                text NOT NULL DEFAULT 'NOT_CONFIGURED'
                        CHECK (status IN ('NOT_CONFIGURED','CONNECTED','DISCONNECTED','PAUSED')),
  status_detail         text NOT NULL DEFAULT '',
  config                jsonb NOT NULL DEFAULT '{}',   -- non-secret settings only
  credentials_encrypted text,                          -- AES-256-GCM, see src/secrets.ts
  last_event_at         timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO integrations (id) VALUES ('YOUTUBE'), ('TELEGRAM'), ('WHATSAPP'), ('EXNESS');

-- Raw input exactly as received. An edited message is a new revision, never an overwrite.
CREATE TABLE source_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source       text NOT NULL CHECK (source IN ('YOUTUBE','TELEGRAM','WHATSAPP','REPLAY')),
  channel_id   text NOT NULL,
  external_id  text NOT NULL,
  revision     integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  kind         text NOT NULL CHECK (kind IN ('TEXT','IMAGE','VOICE','TRANSCRIPT','FRAME','CHAT')),
  body         text,
  content_hash text NOT NULL,
  raw          jsonb NOT NULL DEFAULT '{}',
  occurred_at  timestamptz NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, channel_id, external_id, revision)
);
CREATE INDEX source_events_hash_idx ON source_events (content_hash, occurred_at);

CREATE TABLE media_assets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_id uuid NOT NULL REFERENCES source_events(id),
  kind            text NOT NULL CHECK (kind IN ('IMAGE','AUDIO','FRAME')),
  path            text NOT NULL,
  mime_type       text NOT NULL,
  sha256          text NOT NULL,
  size_bytes      bigint NOT NULL CHECK (size_bytes >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_event_id, sha256)
);

CREATE TABLE transcripts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_id uuid NOT NULL REFERENCES source_events(id),
  media_asset_id  uuid REFERENCES media_assets(id),
  text            text NOT NULL,
  segments        jsonb NOT NULL DEFAULT '[]',  -- [{start, end, text}]
  language        text,
  model           text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE instruments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  broker         text NOT NULL,
  symbol         text NOT NULL,
  category       text,
  contract_size  numeric CHECK (contract_size > 0),
  min_lot        numeric CHECK (min_lot > 0),
  max_lot        numeric,
  lot_step       numeric CHECK (lot_step > 0),
  tick_size      numeric CHECK (tick_size > 0),
  tick_value     numeric,
  digits         integer,
  min_stop_ticks numeric,
  currency       text,
  tradable       boolean NOT NULL DEFAULT false,
  specification  jsonb NOT NULL DEFAULT '{}',   -- broker response as received
  synced_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (broker, symbol)
);

CREATE TABLE market_snapshots (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instrument_id uuid NOT NULL REFERENCES instruments(id),
  bid           numeric NOT NULL,
  ask           numeric NOT NULL,
  market_open   boolean NOT NULL,
  taken_at      timestamptz NOT NULL,
  CHECK (ask >= bid)
);
CREATE INDEX market_snapshots_idx ON market_snapshots (instrument_id, taken_at DESC);

CREATE TABLE signals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_id uuid NOT NULL REFERENCES source_events(id),
  source          text NOT NULL,
  instrument      text,
  direction       text CHECK (direction IN ('BUY','SELL')),
  entry_type      text CHECK (entry_type IN ('MARKET','LIMIT','STOP')),
  entry_min       numeric,
  entry_max       numeric,
  stop_loss       numeric,
  take_profit     numeric[] NOT NULL DEFAULT '{}',
  timeframe       text,
  confidence      numeric CHECK (confidence BETWEEN 0 AND 1),  -- extraction certainty, not win probability
  status          text NOT NULL CHECK (status IN
                  ('PENDING','NEEDS_APPROVAL','APPROVED','REJECTED','EXECUTED','CANCELLED','EXPIRED','CLOSED')),
  status_reasons  jsonb NOT NULL DEFAULT '[]',
  extraction      jsonb NOT NULL,                -- validated extractor output
  dedupe_key      text NOT NULL,
  signalled_at    timestamptz NOT NULL,
  expires_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (entry_max >= entry_min)
);
CREATE INDEX signals_status_idx ON signals (status, signalled_at DESC);
CREATE INDEX signals_dedupe_idx ON signals (dedupe_key, signalled_at DESC);

CREATE TABLE signal_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  signal_id       uuid REFERENCES signals(id),   -- null when an update matched nothing
  source_event_id uuid REFERENCES source_events(id),
  event_type      text NOT NULL CHECK (event_type IN
                  ('NEW_TRADE','ENTRY_UPDATE','SL_UPDATE','TP_UPDATE','PARTIAL_CLOSE','CLOSE_TRADE',
                   'CANCEL_SIGNAL','COMMENTARY','UNKNOWN','STATUS_CHANGE')),
  payload         jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signal_events_signal_idx ON signal_events (signal_id, id);

CREATE TABLE approvals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id    uuid NOT NULL REFERENCES signals(id),
  reasons      jsonb NOT NULL,
  proposed     jsonb NOT NULL,
  decision     text CHECK (decision IN ('APPROVED','REJECTED')),
  edited       jsonb,
  decided_by   uuid REFERENCES users(id),
  decided_at   timestamptz,
  requested_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((decision IS NULL) = (decided_at IS NULL))
);
CREATE UNIQUE INDEX approvals_one_open_idx ON approvals (signal_id) WHERE decision IS NULL;

CREATE TABLE risk_checks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id  uuid NOT NULL REFERENCES signals(id),
  passed     boolean NOT NULL,
  checks     jsonb NOT NULL,        -- every rule with its inputs and result
  risk       jsonb NOT NULL,        -- risk settings used at that moment
  volume     numeric,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_key   text NOT NULL UNIQUE,      -- idempotency: one intent, one order
  environment     text NOT NULL CHECK (environment IN ('PAPER','DEMO')),
  signal_id       uuid REFERENCES signals(id),
  risk_check_id   uuid REFERENCES risk_checks(id),
  instrument_id   uuid NOT NULL REFERENCES instruments(id),
  direction       text NOT NULL CHECK (direction IN ('BUY','SELL')),
  type            text NOT NULL CHECK (type IN ('MARKET','LIMIT','STOP')),
  volume          numeric NOT NULL CHECK (volume > 0),
  price           numeric,
  stop_loss       numeric NOT NULL,          -- no order can exist without a stop
  take_profit     numeric,
  status          text NOT NULL CHECK (status IN
                  ('CREATED','SUBMITTED','UNCERTAIN','PENDING','FILLED','REJECTED','CANCELLED')),
  broker_order_id text,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (environment, broker_order_id)
);

CREATE TABLE positions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment        text NOT NULL CHECK (environment IN ('PAPER','DEMO')),
  order_id           uuid REFERENCES orders(id),
  signal_id          uuid REFERENCES signals(id),
  instrument_id      uuid NOT NULL REFERENCES instruments(id),
  broker_position_id text,
  direction          text NOT NULL CHECK (direction IN ('BUY','SELL')),
  volume_opened      numeric NOT NULL CHECK (volume_opened > 0),
  volume_open        numeric NOT NULL CHECK (volume_open >= 0),
  entry_price        numeric NOT NULL,
  stop_loss          numeric,
  take_profit        numeric[] NOT NULL DEFAULT '{}',
  realized_pnl       numeric NOT NULL DEFAULT 0,
  opened_at          timestamptz NOT NULL,
  closed_at          timestamptz,
  CHECK (volume_open <= volume_opened),
  CHECK ((closed_at IS NULL) = (volume_open > 0)),
  UNIQUE (environment, broker_position_id)
);
CREATE INDEX positions_open_idx ON positions (environment) WHERE closed_at IS NULL;

CREATE TABLE deals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position_id    uuid NOT NULL REFERENCES positions(id),
  order_id       uuid REFERENCES orders(id),
  broker_deal_id text,
  kind           text NOT NULL CHECK (kind IN ('OPEN','PARTIAL_CLOSE','CLOSE')),
  reason         text NOT NULL,
  volume         numeric NOT NULL CHECK (volume > 0),
  price          numeric NOT NULL,
  commission     numeric NOT NULL DEFAULT 0,
  swap           numeric NOT NULL DEFAULT 0,
  pnl            numeric NOT NULL DEFAULT 0,
  executed_at    timestamptz NOT NULL,
  UNIQUE (position_id, broker_deal_id)
);

CREATE TABLE audit_logs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  level      text NOT NULL CHECK (level IN ('INFO','WARN','ERROR')),
  category   text NOT NULL,
  event      text NOT NULL,
  message    text NOT NULL,
  actor_id   uuid REFERENCES users(id),
  data       jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_filter_idx ON audit_logs (category, id DESC);

-- Append-only tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['source_events','transcripts','signal_events','risk_checks','deals','audit_logs'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t || '_no_truncate', t);
  END LOOP;
  -- These change state but are never removed.
  FOREACH t IN ARRAY ARRAY['signals','approvals','orders','positions'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t || '_permanent', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t || '_no_truncate', t);
  END LOOP;
END $$;
