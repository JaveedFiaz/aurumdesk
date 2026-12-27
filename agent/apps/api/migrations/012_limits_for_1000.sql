-- The owner's wish of 2026-12-28, for a balance of 1000 dollars: 0.02 lots for both markets, and limits that fit them.
UPDATE settings SET risk = risk || '{"fixedLots": {"XAUUSD": 0.02, "BTCUSD": 0.02}, "maxCombinedRiskPct": 3, "maxDailyLossPct": 4}'::jsonb;
INSERT INTO audit_logs (level, category, event, message)
  SELECT 'WARN', 'RISK', 'RISK_CHANGED', 'Limits set for a balance of 1000: XAUUSD and BTCUSD 0.02 lots, combined open risk 3%, daily loss 4%' FROM settings;
