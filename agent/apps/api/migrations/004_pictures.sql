-- Pictures are kept in the database, so that a backup holds the evidence for every signal read from one.
ALTER TABLE media_assets DROP COLUMN path, ADD COLUMN bytes bytea NOT NULL, ADD CONSTRAINT media_assets_size_check CHECK (octet_length(bytes) = size_bytes);
CREATE TRIGGER media_assets_append_only BEFORE UPDATE OR DELETE ON media_assets FOR EACH ROW EXECUTE FUNCTION forbid_change();
