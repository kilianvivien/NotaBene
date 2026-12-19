//! Derived data only. Extraction never holds the database lock.
use super::{DbResult, Store};
use notabene_docparse_client::PageText;
use rusqlite::params;

pub fn pending(store: &Store) -> DbResult<Vec<(String, String)>> {
    store.ensure_writable()?;
    store.with(|db| {
        let mut stmt = db.prepare("SELECT a.id, a.asset_id FROM attachments a
            JOIN assets s ON s.id=a.asset_id LEFT JOIN pdf_indexed i ON i.attachment_id=a.id
            WHERE i.attachment_id IS NULL AND (s.mime='application/pdf' OR lower(a.name) LIKE '%.pdf')
            ORDER BY a.created_at DESC")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
}

pub fn publish(store: &Store, id: &str, asset: &str, pages: Vec<PageText>) -> DbResult<()> {
    if pages.len() > 5000
        || pages.iter().any(|entry| !(1..=5000).contains(&entry.page))
        || pages.iter().map(|entry| entry.text.len()).sum::<usize>() > 16 * 1024 * 1024
    {
        return Err(super::DbError::Other("too_large:pdf index".into()));
    }
    store.write(crate::db::LibraryChange::PdfIndex, |tx| {
        // Deleted or replaced during parsing, or another job already finished.
        if tx.execute("INSERT OR IGNORE INTO pdf_indexed SELECT id FROM attachments WHERE id=? AND asset_id=?", params![id,asset])? == 0 {
            return Ok(());
        }
        let mut page = tx.prepare("INSERT INTO pdf_pages(attachment_id,page) VALUES(?,?)")?;
        let mut text = tx.prepare("INSERT INTO pdf_fts(rowid,body) VALUES(?,?)")?;
        for entry in pages {
            let row = page.insert(params![id,entry.page])?;
            text.execute(params![row,entry.text])?;
        }
        Ok(())
    })
}
