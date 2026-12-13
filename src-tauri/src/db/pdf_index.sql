-- A completed attachment can have no text (scanned handouts).
CREATE TABLE IF NOT EXISTS pdf_indexed (
    attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS pdf_pages (
    id INTEGER PRIMARY KEY,
    attachment_id TEXT NOT NULL REFERENCES pdf_indexed(attachment_id) ON DELETE CASCADE,
    page INTEGER NOT NULL,
    UNIQUE(attachment_id, page)
);
CREATE VIRTUAL TABLE IF NOT EXISTS pdf_fts USING fts5(
    body, tokenize = "unicode61 remove_diacritics 2"
);
CREATE TRIGGER IF NOT EXISTS pdf_page_deleted AFTER DELETE ON pdf_pages BEGIN
    DELETE FROM pdf_fts WHERE rowid = old.id;
END;
CREATE TRIGGER IF NOT EXISTS pdf_replaced AFTER UPDATE OF asset_id ON attachments
WHEN old.asset_id != new.asset_id BEGIN
    DELETE FROM pdf_indexed WHERE attachment_id = old.id;
END;
