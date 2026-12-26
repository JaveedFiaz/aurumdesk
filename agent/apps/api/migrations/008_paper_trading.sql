-- Paper trading: Exness prices from the owner's MetaTrader 5, a simulated account, and changes to open trades.

-- The everyday name (XAUUSD) for the broker's own symbol (XAUUSDm). Null when the broker's symbol has no plain form.
ALTER TABLE instruments ADD COLUMN name text;
CREATE INDEX instruments_name_idx ON instruments (name) WHERE broker = 'EXNESS';

-- The latest price of each instrument. `cursor` is the broker's time of the last price move the paper engine handled,
-- so after an interruption the missed moves are fetched and handled once, in order.
CREATE TABLE quotes (
  instrument_id uuid PRIMARY KEY REFERENCES instruments(id),
  bid           numeric NOT NULL CHECK (bid > 0),
  ask           numeric NOT NULL CHECK (ask >= bid),
  open          boolean NOT NULL,
  at            timestamptz NOT NULL,
  cursor        bigint NOT NULL
);

CREATE TABLE paper_accounts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  currency           text NOT NULL,
  start_balance      numeric NOT NULL CHECK (start_balance > 0),
  leverage           numeric NOT NULL CHECK (leverage > 0),
  commission_per_lot numeric NOT NULL DEFAULT 0 CHECK (commission_per_lot >= 0),
  slippage_pct       numeric NOT NULL DEFAULT 50 CHECK (slippage_pct >= 0),   -- of the spread, each time a trade fills at the market
  charge_swap        boolean NOT NULL DEFAULT true,
  started_at         timestamptz NOT NULL DEFAULT now(),
  ended_at           timestamptz
);
CREATE UNIQUE INDEX paper_accounts_current_idx ON paper_accounts ((true)) WHERE ended_at IS NULL;

ALTER TABLE orders
  ADD COLUMN paper_account_id uuid REFERENCES paper_accounts(id),
  ADD COLUMN signal_version   integer,
  ADD COLUMN targets          numeric[] NOT NULL DEFAULT '{}';
ALTER TABLE positions
  ADD COLUMN paper_account_id uuid REFERENCES paper_accounts(id),
  ADD COLUMN swap             numeric NOT NULL DEFAULT 0,  -- charged but not yet part of a deal
  ADD COLUMN swap_at          timestamptz;                 -- when the next night is charged

-- A signal opens at most one paper trade, whatever the code does.
CREATE UNIQUE INDEX positions_signal_idx ON positions (environment, signal_id);
CREATE UNIQUE INDEX orders_active_signal_idx ON orders (environment, signal_id) WHERE status NOT IN ('REJECTED','CANCELLED');

-- A new paper account starts its own trading day.
ALTER TABLE risk_days ADD COLUMN paper_account_id uuid REFERENCES paper_accounts(id);
ALTER TABLE risk_days DROP CONSTRAINT risk_days_environment_ends_at_key;
ALTER TABLE risk_days ADD CONSTRAINT risk_days_one_per_day UNIQUE NULLS NOT DISTINCT (environment, ends_at, paper_account_id);

-- Wait for a candle to close beyond the entry, and enter when the price comes back to it.
ALTER TABLE signals ADD COLUMN retest boolean NOT NULL DEFAULT false;

-- What a message, or the owner, wants done to an open trade. The engine carries it out or says why not.
CREATE TABLE trade_actions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq          bigint GENERATED ALWAYS AS IDENTITY,
  signal_id    uuid NOT NULL REFERENCES signals(id),
  action       jsonb NOT NULL,
  actor_id     uuid REFERENCES users(id),
  status       text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','DONE','REFUSED')),
  result       text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  handled_at   timestamptz
);
CREATE INDEX trade_actions_waiting_idx ON trade_actions (seq) WHERE status = 'WAITING';

-- How the agent would have handled a past signal, on Exness's price history.
CREATE TABLE replays (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id    uuid NOT NULL REFERENCES signals(id),
  from_at      timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','DONE','FAILED')),
  result       jsonb,
  error        text,
  requested_by uuid REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['paper_accounts','trade_actions'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t || '_permanent', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t || '_no_truncate', t);
  END LOOP;
END $$;

-- Trades can only open in demo auto trading. "Monitoring only" always means no trades.
UPDATE settings SET new_trading_enabled = false WHERE mode = 'MONITORING';
ALTER TABLE settings ADD CONSTRAINT settings_mode_trading_check CHECK (mode = 'DEMO_AUTO' OR NOT new_trading_enabled);
