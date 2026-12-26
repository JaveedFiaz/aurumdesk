-- Telegram: which chats the agent may read, and message types it cannot read yet.
CREATE TABLE telegram_chats (
  chat_id         text PRIMARY KEY,
  type            text NOT NULL CHECK (type IN ('CHANNEL','PRIVATE','GROUP')),
  title           text NOT NULL,
  -- Nothing from a chat is stored until the owner allows it.
  status          text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','ALLOWED','BLOCKED')),
  can_read        boolean NOT NULL DEFAULT true,
  last_message_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Any member could post a signal in a group.
  CONSTRAINT telegram_no_groups CHECK (type <> 'GROUP' OR status <> 'ALLOWED')
);

ALTER TABLE source_events DROP CONSTRAINT source_events_kind_check;
ALTER TABLE source_events ADD CONSTRAINT source_events_kind_check
  CHECK (kind IN ('TEXT','IMAGE','VOICE','VIDEO','OTHER','TRANSCRIPT','FRAME','CHAT'));
