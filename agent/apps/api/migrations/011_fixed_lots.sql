-- The owner's wish of 2026-12-28: a fixed size instead of 0.25% of equity for gold and Bitcoin.
UPDATE settings SET risk = risk || '{"fixedLots": {"XAUUSD": 0.02, "BTCUSD": 0.03}}'::jsonb;
INSERT INTO audit_logs (level, category, event, message)
  SELECT 'INFO', 'RISK', 'RISK_CHANGED', 'Fixed trade size set: XAUUSD 0.02 lots, BTCUSD 0.03 lots' FROM settings;
