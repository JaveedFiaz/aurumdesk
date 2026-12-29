-- The owner's wish of 2026-12-29: "change rule to candle close below only". A Telegram plan enters at the close beyond its level, without the return.
ALTER TABLE signals ADD COLUMN close_only boolean NOT NULL DEFAULT false;
UPDATE settings SET risk = risk || '{"telegramCloseOnly": true}'::jsonb;
-- Plans that still wait for their candle follow the new rule. One whose order already waits keeps it.
UPDATE signals s SET close_only = true WHERE s.source = 'TELEGRAM' AND s.retest AND s.entry_type <> 'MARKET' AND s.status IN ('PENDING','NEEDS_APPROVAL','APPROVED')
  AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.signal_id = s.id);
INSERT INTO audit_logs (level, category, event, message)
  SELECT 'WARN', 'RISK', 'RISK_CHANGED', 'Telegram plans now enter when a candle closes beyond their level. They no longer wait for the price to come back' FROM settings;
