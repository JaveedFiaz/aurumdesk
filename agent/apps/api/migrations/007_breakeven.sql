-- How far a trade must be in profit before its stop moves to the entry.
UPDATE settings SET risk = '{"breakevenDistances": {"XAUUSD": 10, "BTCUSD": 500}}'::jsonb || risk;
