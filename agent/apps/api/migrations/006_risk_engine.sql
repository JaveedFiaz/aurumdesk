-- Risk engine: own stop distances, daily loss lock, and orders that cannot exist without a passed check.

UPDATE settings SET risk = '{"stopDistances": {"XAUUSD": 9, "BTCUSD": 350}, "maxEntryDriftPctOfStop": 25, "maxLeverage": 10, "dailyResetHourUtc": 0}'::jsonb || risk;

-- Set when the daily loss limit is reached. Only a person clears it, and not before daily_lock_until.
ALTER TABLE settings
  ADD COLUMN daily_lock_until timestamptz,
  ADD CONSTRAINT settings_daily_lock_check CHECK (daily_lock_until IS NULL OR NOT new_trading_enabled);

-- A trading day and the equity it began with. ends_at is fixed when the day starts, so changing the reset hour cannot give a fresh loss budget.
CREATE TABLE risk_days (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment  text NOT NULL CHECK (environment IN ('PAPER','DEMO')),
  started_at   timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  start_equity numeric NOT NULL CHECK (start_equity > 0),
  CHECK (ends_at > started_at),
  UNIQUE (environment, ends_at)
);
CREATE TRIGGER risk_days_append_only BEFORE UPDATE OR DELETE ON risk_days FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER risk_days_no_truncate BEFORE TRUNCATE ON risk_days FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

ALTER TABLE risk_checks
  ADD COLUMN environment   text NOT NULL CHECK (environment IN ('PAPER','DEMO')),
  ADD COLUMN instrument_id uuid NOT NULL REFERENCES instruments(id),
  ADD COLUMN direction     text,
  ADD COLUMN stop_loss     numeric,
  ADD COLUMN risk_amount   numeric CHECK (risk_amount >= 0),
  ADD CONSTRAINT risk_checks_passed_check CHECK (NOT passed OR (volume > 0 AND stop_loss IS NOT NULL AND risk_amount IS NOT NULL AND direction IS NOT NULL));
CREATE INDEX risk_checks_signal_idx ON risk_checks (signal_id, created_at DESC);

-- The last line of defence. Whatever the code does, an order needs its own fresh, passed check and trading that is switched on.
CREATE FUNCTION guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s settings; c risk_checks;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.volume, NEW.environment, NEW.risk_check_id, NEW.signal_id, NEW.instrument_id, NEW.direction, NEW.stop_loss)
       IS DISTINCT FROM (OLD.volume, OLD.environment, OLD.risk_check_id, OLD.signal_id, OLD.instrument_id, OLD.direction, OLD.stop_loss) THEN
      RAISE EXCEPTION 'An order cannot be changed after its risk check';
    END IF;
    RETURN NEW;
  END IF;
  -- Waits for an emergency stop that is being saved at this moment.
  SELECT * INTO s FROM settings FOR SHARE;
  IF s.emergency_stop OR s.daily_lock_until IS NOT NULL OR NOT s.new_trading_enabled THEN
    RAISE EXCEPTION 'New trading is not allowed';
  END IF;
  SELECT * INTO c FROM risk_checks WHERE id = NEW.risk_check_id;
  IF NOT FOUND OR NOT c.passed OR c.created_at < now() - interval '1 minute'
     OR (c.signal_id, c.environment, c.instrument_id, c.direction, c.stop_loss) IS DISTINCT FROM (NEW.signal_id, NEW.environment, NEW.instrument_id, NEW.direction, NEW.stop_loss)
     OR NEW.volume > c.volume THEN
    RAISE EXCEPTION 'An order needs its own passed risk check';
  END IF;
  -- Paper and demo trades alike use Exness's own instruments and prices.
  IF NOT EXISTS (SELECT 1 FROM instruments WHERE id = NEW.instrument_id AND broker = 'EXNESS') THEN
    RAISE EXCEPTION 'Only Exness instruments can be traded';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_guard BEFORE INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_order();
CREATE UNIQUE INDEX orders_risk_check_idx ON orders (risk_check_id);
