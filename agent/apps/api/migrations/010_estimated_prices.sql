-- Paper trading without the owner's PC: a public price, corrected by the difference to the Exness price the owner reads in the app.

ALTER TABLE settings ADD COLUMN estimate_prices boolean NOT NULL DEFAULT false;

-- Each comparison of the two prices. The newest one of a market counts.
CREATE TABLE price_checks (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instrument text NOT NULL,
  bid        numeric NOT NULL CHECK (bid > 0),
  ask        numeric NOT NULL CHECK (ask >= bid),
  base       numeric NOT NULL CHECK (base > 0),      -- the public price at that moment
  unsure     numeric NOT NULL CHECK (unsure >= 0),   -- how far off the difference can be, because the price moved meanwhile
  actor_id   uuid REFERENCES users(id),
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX price_checks_newest_idx ON price_checks (instrument, id DESC);

CREATE OR REPLACE FUNCTION guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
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
  -- Demo trades use Exness's own instruments and prices. Paper trades may also use estimated ones.
  IF NOT EXISTS (SELECT 1 FROM instruments WHERE id = NEW.instrument_id AND (broker = 'EXNESS' OR (broker = 'ESTIMATE' AND NEW.environment = 'PAPER'))) THEN
    RAISE EXCEPTION 'Only Exness instruments can be traded';
  END IF;
  RETURN NEW;
END $$;
