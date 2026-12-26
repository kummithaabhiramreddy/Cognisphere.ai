'use strict';

/**
 * CogniSphere AI — Versioned Idempotent SQLite Schema Migrations
 * Preserves all existing Phase 1 data; never drops or overwrites user tables.
 */

const MIGRATIONS = [
  {
    version: 1,
    name: 'phase2_core_tables_and_columns',
    up(db) {
      // Safe column additions for existing `conversations` table
      const convCols = new Set(db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name));
      if (!convCols.has('archived')) db.exec('ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
      if (!convCols.has('project_id')) db.exec("ALTER TABLE conversations ADD COLUMN project_id TEXT NOT NULL DEFAULT ''");
      if (!convCols.has('sync_version')) db.exec('ALTER TABLE conversations ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 1');

      // User profiles & preferences
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_preferences (
          user_id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL DEFAULT '',
          theme TEXT NOT NULL DEFAULT 'dark',
          memory_enabled INTEGER NOT NULL DEFAULT 1,
          auto_summary_enabled INTEGER NOT NULL DEFAULT 1,
          saved_instructions TEXT NOT NULL DEFAULT '',
          prefs_json TEXT NOT NULL DEFAULT '{}',
          updated_at INTEGER NOT NULL
        );
      `);

      // Normalized individual messages (linked to conversations)
      db.exec(`
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          seq_num INTEGER NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          versions_json TEXT NOT NULL DEFAULT '[]',
          active_version INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'completed',
          meta_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conv_seq ON messages(conversation_id, seq_num ASC);
        CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, updated_at DESC);
      `);

      // Message <-> File attachments join table
      db.exec(`
        CREATE TABLE IF NOT EXISTS message_attachments (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL,
          file_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          version_num INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          UNIQUE(message_id, file_id, version_num)
        );
        CREATE INDEX IF NOT EXISTS idx_msg_att_msg ON message_attachments(message_id);
      `);

      // Projects table
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          instructions TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, updated_at DESC);
      `);

      // Memory Center records (strictly separates user-approved memory from auto summaries)
      db.exec(`
        CREATE TABLE IF NOT EXISTS memory_records (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'approved_preference',
          project_id TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL,
          user_approved INTEGER NOT NULL DEFAULT 0,
          source_conversation_id TEXT NOT NULL DEFAULT '',
          meta_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_memrec_user_kind ON memory_records(user_id, kind, updated_at DESC);
      `);

      // AI task history (tracks completed, failed & incomplete generation states)
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_tasks (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL DEFAULT '',
          task_type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          error_text TEXT NOT NULL DEFAULT '',
          meta_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_aitasks_user_conv ON ai_tasks(user_id, conversation_id, updated_at DESC);
      `);

      // Safe migration recovery backups (never deletes original source payload)
      db.exec(`
        CREATE TABLE IF NOT EXISTS migration_backups (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          source TEXT NOT NULL,
          record_count INTEGER NOT NULL DEFAULT 0,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_migbak_user ON migration_backups(user_id, created_at DESC);
      `);
    },
  },
];

function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => Number(r.version)));
  let count = 0;
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    m.up(db);
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, Date.now());
    count++;
  }
  return { appliedNow: count, currentVersion: MIGRATIONS[MIGRATIONS.length - 1].version };
}

module.exports = { runMigrations, MIGRATIONS };
