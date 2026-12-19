-- A generation belongs to exactly one version of a source. Never reuse it,
-- even when an import replaces a note or SQLite recycles a PDF rowid.
CREATE TABLE IF NOT EXISTS semantic_sources (
    generation INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id TEXT UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
    page_id INTEGER UNIQUE REFERENCES pdf_pages(id) ON DELETE CASCADE,
    model TEXT,
    CHECK ((note_id IS NULL) != (page_id IS NULL))
);
CREATE INDEX IF NOT EXISTS semantic_pending ON semantic_sources(generation) WHERE model IS NULL;
CREATE TABLE IF NOT EXISTS semantic_vectors (
    source INTEGER NOT NULL REFERENCES semantic_sources(generation) ON DELETE CASCADE,
    block INTEGER NOT NULL,
    digest BLOB NOT NULL,
    language TEXT NOT NULL CHECK(language IN ('en','fr')),
    vector BLOB NOT NULL,
    PRIMARY KEY (source, block)
);
CREATE INDEX IF NOT EXISTS semantic_digest ON semantic_vectors(digest);

CREATE TRIGGER IF NOT EXISTS semantic_note_added AFTER INSERT ON notes BEGIN
    INSERT INTO semantic_sources(note_id) VALUES(new.id);
END;
CREATE TRIGGER IF NOT EXISTS semantic_note_changed AFTER UPDATE OF title,doc_json ON notes
WHEN old.title != new.title OR old.doc_json != new.doc_json BEGIN
    DELETE FROM semantic_sources WHERE note_id = old.id;
    INSERT INTO semantic_sources(note_id) VALUES(new.id);
END;
CREATE TRIGGER IF NOT EXISTS semantic_page_added AFTER INSERT ON pdf_pages BEGIN
    INSERT INTO semantic_sources(page_id) VALUES(new.id);
END;
INSERT OR IGNORE INTO semantic_sources(note_id) SELECT id FROM notes;
INSERT OR IGNORE INTO semantic_sources(page_id) SELECT id FROM pdf_pages;
