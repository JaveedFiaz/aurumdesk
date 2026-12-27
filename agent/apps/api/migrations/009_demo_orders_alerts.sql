-- Orders on the owner's Exness demo account, alerts on the owner's devices.

-- Off until the owner switches it on. The demo account then follows the paper trades.
ALTER TABLE settings ADD COLUMN demo_orders boolean NOT NULL DEFAULT false;

ALTER TABLE orders
  ADD COLUMN broker_magic bigint,   -- MetaTrader's own mark on the order, the position and every deal, so nothing is ever guessed
  ADD COLUMN account_key  text;     -- a fingerprint of the demo account. The account number is never stored
CREATE UNIQUE INDEX orders_magic_idx ON orders (broker_magic) WHERE broker_magic IS NOT NULL;
ALTER TABLE orders ADD CONSTRAINT orders_demo_mark_check CHECK (environment <> 'DEMO' OR (broker_magic IS NOT NULL AND account_key IS NOT NULL)) NOT VALID;
ALTER TABLE positions ADD COLUMN close_requested boolean NOT NULL DEFAULT false;

-- Another demo account starts its own trading day.
ALTER TABLE risk_days ADD COLUMN account_key text;
ALTER TABLE risk_days DROP CONSTRAINT risk_days_one_per_day;
ALTER TABLE risk_days ADD CONSTRAINT risk_days_one_per_day UNIQUE NULLS NOT DISTINCT (environment, ends_at, paper_account_id, account_key);

CREATE FUNCTION guard_demo_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.environment = 'DEMO' AND NOT EXISTS (SELECT 1 FROM settings WHERE demo_orders AND mode = 'DEMO_AUTO') THEN
    RAISE EXCEPTION 'Orders on the demo account are switched off';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_guard_demo BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION guard_demo_order();

-- Web push. The private key is encrypted.
CREATE TABLE push_keys (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  public_key  text NOT NULL,
  private_key text NOT NULL
);
CREATE TABLE push_devices (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   text NOT NULL UNIQUE,
  keys       jsonb NOT NULL,
  label      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at timestamptz
);
