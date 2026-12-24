# Backup compatibility fixtures

The top-level archives came from tagged versions of the desktop archive writer using synthetic library data and an in-memory asset provider. The matching release reader verified each archive. The versions cover schema changes from 7 to 12.

| Release | Commit  | Schema | Focus                                |
| ------- | ------- | ------ | ------------------------------------ |
| 0.8.0   | d38fe01 | 7      | Notes, snapshots and files           |
| 1.1.0   | d40eb57 | 8      | Course vocabulary                    |
| 1.2.0   | 80ed711 | 9      | Note and task import metadata        |
| 1.5.0   | 925d37d | 10     | Timetables and lecture settings      |
| 1.6.0   | 0537e0d | 11     | Edited and dismissed PDF annotations |
| 1.9.0   | 82c86f1 | 12     | PDF search after reindexing          |

The archives in `managed/` are reduced, anonymized samples of local managed backups. They retain historical row layouts and relationships between selected notes, courses, tags, snapshots, tasks and attachments. All identifiers, text, dates, filenames and asset bytes were replaced. The manifests and checksums were rebuilt. The earliest available managed sample was 1.4.12.

From `src-tauri`, run `cargo test backup::tests` for the checked-in fixtures. To exercise unmodified local archives, set `NB_BACKUP_CORPUS` to the backup directory and run `cargo test restores_managed_backup_corpus -- --ignored --nocapture`. Each restore uses its own temporary database and asset directory. Keep original backups outside the repository.
