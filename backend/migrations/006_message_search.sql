CREATE INDEX IF NOT EXISTS idx_messages_body_search ON messages USING GIN (to_tsvector('simple', body));
