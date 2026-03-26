-- =============================================================================
-- Function Catalog — 1.37M functions from O: and Z: drives
-- =============================================================================

CREATE TABLE IF NOT EXISTS function_catalog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  args TEXT DEFAULT '[]',
  is_async INTEGER DEFAULT 0,
  line_number INTEGER DEFAULT 0,
  decorators TEXT DEFAULT '[]',
  has_docstring INTEGER DEFAULT 0,
  source_drive TEXT DEFAULT 'O_drive',
  directory TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_fc_name ON function_catalog(name);
CREATE INDEX IF NOT EXISTS idx_fc_file ON function_catalog(file_path);
CREATE INDEX IF NOT EXISTS idx_fc_directory ON function_catalog(directory);
CREATE INDEX IF NOT EXISTS idx_fc_source ON function_catalog(source_drive);

-- FTS5 for full-text search on function names and file paths
CREATE VIRTUAL TABLE IF NOT EXISTS function_catalog_fts USING fts5(
  name,
  file_path,
  directory,
  content=function_catalog,
  content_rowid=id,
  tokenize='porter unicode61'
);

-- Triggers to keep FTS in sync
CREATE TRIGGER IF NOT EXISTS fc_ai AFTER INSERT ON function_catalog BEGIN
  INSERT INTO function_catalog_fts(rowid, name, file_path, directory)
  VALUES (new.id, new.name, new.file_path, new.directory);
END;

-- Stats table for tracking ingestion progress
CREATE TABLE IF NOT EXISTS catalog_stats (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
