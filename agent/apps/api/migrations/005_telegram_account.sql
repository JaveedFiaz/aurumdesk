-- Reading one chosen chat with the owner's own Telegram account. The sign-in is stored in credentials_encrypted.
ALTER TABLE integrations DROP CONSTRAINT integrations_id_check;
ALTER TABLE integrations ADD CONSTRAINT integrations_id_check CHECK (id IN ('YOUTUBE','TELEGRAM','TELEGRAM_ACCOUNT','WHATSAPP','EXNESS','AI'));
INSERT INTO integrations (id) VALUES ('TELEGRAM_ACCOUNT');
