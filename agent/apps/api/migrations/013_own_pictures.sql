-- The owner's wish of 2026-12-29: a chart picture they send to the bot themselves is traded without asking, when the price comes back to its area.
UPDATE settings SET risk = risk || '{"ownPictures": true}'::jsonb;
INSERT INTO audit_logs (level, category, event, message)
  SELECT 'WARN', 'RISK', 'RISK_CHANGED', 'Pictures you send to your bot are traded without asking when they are clear, after the area, a candle close and the retest' FROM settings;
