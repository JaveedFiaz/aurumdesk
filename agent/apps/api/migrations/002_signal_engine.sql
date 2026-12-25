-- Signal engine: processing results, approvals for updates, optional AI reader.

-- Processing order. Messages are always handled in the order they arrived.
ALTER TABLE source_events ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE;

-- One row per processed message, written in the same transaction as its effects.
-- Its existence is what makes processing happen exactly once.
CREATE TABLE extractions (
  source_event_id uuid PRIMARY KEY REFERENCES source_events(id),
  extractor       text NOT NULL,
  events          jsonb NOT NULL,
  details         jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER extractions_append_only BEFORE UPDATE OR DELETE ON extractions FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER extractions_no_truncate BEFORE TRUNCATE ON extractions FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Increases on every change, so an approval can only apply to exactly what was on screen.
ALTER TABLE signals ADD COLUMN version integer NOT NULL DEFAULT 1;
CREATE INDEX signals_source_event_idx ON signals (source_event_id);
CREATE INDEX signals_recent_idx ON signals (signalled_at DESC, id);

-- An approval is for a new trade (signal_id) or for an update that needs a decision (update_event).
ALTER TABLE approvals
  ALTER COLUMN signal_id DROP NOT NULL,
  ADD COLUMN kind text NOT NULL DEFAULT 'NEW_TRADE' CHECK (kind IN ('NEW_TRADE','UPDATE')),
  ADD COLUMN source_event_id uuid REFERENCES source_events(id),
  ADD COLUMN candidate_ids uuid[] NOT NULL DEFAULT '{}',
  DROP CONSTRAINT approvals_decision_check,
  ADD CONSTRAINT approvals_decision_check CHECK (decision IN ('APPROVED','REJECTED','SUPERSEDED','EXPIRED')),
  ADD CONSTRAINT approvals_subject_check CHECK (kind = 'UPDATE' OR signal_id IS NOT NULL);
DROP INDEX approvals_one_open_idx;
CREATE UNIQUE INDEX approvals_one_open_idx ON approvals (signal_id) WHERE decision IS NULL AND kind = 'NEW_TRADE';
CREATE INDEX approvals_open_idx ON approvals (requested_at) WHERE decision IS NULL;

ALTER TABLE integrations DROP CONSTRAINT integrations_id_check;
ALTER TABLE integrations ADD CONSTRAINT integrations_id_check CHECK (id IN ('YOUTUBE','TELEGRAM','WHATSAPP','EXNESS','AI'));
INSERT INTO integrations (id, config) VALUES ('AI', '{"enabled": false, "model": "claude-opus-5-6"}');

UPDATE settings SET risk = '{"marketSignalMinutes": 15, "pendingSignalHours": 24}'::jsonb || risk;
