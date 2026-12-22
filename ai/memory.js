// Backend Multi-Layer Memory & Personalization Engine: /api/memory
// Uses Node built-in node:sqlite (DatabaseSync) when available with automatic graceful fallback
// Enforces strict user_id partitioning, secret redaction, prompt-injection sanitization, and CRUD controls.

const os = require('os');
const path = require('path');
const CogniCore = require('./cogni-core.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const rateHits = new Map();
const fallbackMemoryByUser = new Map();

let _dbInstance = null;
let _dbInitAttempted = false;
let _dbUnavailableReason = '';

function sanitizeUserId(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 48);
  return clean;
}

function resolveAuthenticatedUserId(req) {
  const hdrUid = sanitizeUserId(req.headers && req.headers['x-cogni-user-id']);
  const bodyUid = sanitizeUserId((req.body && req.body.userId) || (req.query && req.query.userId));
  if (hdrUid && bodyUid && hdrUid !== bodyUid) {
    return { ok: false, status: 403, error: 'Cross-user memory access denied (userId mismatch).' };
  }
  const userId = hdrUid || bodyUid || 'default';
  return { ok: true, userId };
}

function getDb() {
  if (process.env.COGNI_MEMORY_FORCE_FAIL === '1') {
    _dbUnavailableReason = 'Simulated database outage';
    return null;
  }
  if (_dbInstance) return _dbInstance;
  if (_dbInitAttempted) return null;
  _dbInitAttempted = true;
  try {
    const sqliteMod = require('node:sqlite');
    if (!sqliteMod || !sqliteMod.DatabaseSync) throw new Error('node:sqlite unavailable');
    const dbPath = process.env.COGNI_MEMORY_DB_PATH || path.join(os.tmpdir(), 'cognisphere-memory-v2.sqlite');
    const db = new sqliteMod.DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS users_memory_settings (
        user_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        categories_json TEXT NOT NULL,
        active_project_slug TEXT DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        layer TEXT NOT NULL,
        category TEXT NOT NULL,
        key_name TEXT DEFAULT '',
        content TEXT NOT NULL,
        confidence REAL DEFAULT 0.9,
        status TEXT NOT NULL DEFAULT 'active',
        superseded_by TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mem_items_user_layer ON memory_items(user_id, layer);
      CREATE INDEX IF NOT EXISTS idx_mem_items_user_status ON memory_items(user_id, status);

      CREATE TABLE IF NOT EXISTS memory_projects (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        tech_stack_json TEXT NOT NULL DEFAULT '[]',
        stage TEXT DEFAULT 'In Development',
        pending_tasks_json TEXT NOT NULL DEFAULT '[]',
        completed_work_json TEXT NOT NULL DEFAULT '[]',
        decisions_json TEXT NOT NULL DEFAULT '[]',
        bugs_json TEXT NOT NULL DEFAULT '[]',
        links_json TEXT NOT NULL DEFAULT '[]',
        constraints_json TEXT NOT NULL DEFAULT '[]',
        latest_update TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, slug)
      );
      CREATE INDEX IF NOT EXISTS idx_mem_projects_user ON memory_projects(user_id);

      CREATE TABLE IF NOT EXISTS memory_episodes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        topic TEXT NOT NULL,
        decisions_json TEXT NOT NULL DEFAULT '[]',
        outcomes_json TEXT NOT NULL DEFAULT '[]',
        pending_tasks_json TEXT NOT NULL DEFAULT '[]',
        research_refs_json TEXT NOT NULL DEFAULT '[]',
        saved_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mem_episodes_user ON memory_episodes(user_id);
    `);
    _dbInstance = db;
    return _dbInstance;
  } catch (e) {
    _dbUnavailableReason = e.message || 'SQLite unavailable';
    return null;
  }
}

function createSqliteBackedAdapter(userId, db) {
  return {
    get(key) {
      if (!db) throw new Error(_dbUnavailableReason || 'Database unavailable');
      const settingsRow = db.prepare('SELECT enabled, categories_json, active_project_slug FROM users_memory_settings WHERE user_id = ?').get(userId);
      const itemRows = db.prepare('SELECT id, layer, category, key_name, content, confidence, status, superseded_by, created_at, updated_at FROM memory_items WHERE user_id = ? ORDER BY updated_at DESC').all(userId);
      const projRows = db.prepare('SELECT * FROM memory_projects WHERE user_id = ?').all(userId);
      const epRows = db.prepare('SELECT * FROM memory_episodes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 25').all(userId);

      if (!settingsRow && !itemRows.length && !projRows.length && !epRows.length) return null;

      const state = {
        version: 2,
        userId,
        enabled: settingsRow ? settingsRow.enabled !== 0 : true,
        categoriesEnabled: settingsRow ? JSON.parse(settingsRow.categories_json) : { preferences: true, projects: true, education: true, knowledge: true, episodic: true, autoExtract: true },
        activeProjectSlug: settingsRow ? settingsRow.active_project_slug : '',
        preferences: {},
        education: {},
        projects: {},
        knowledge: [],
        episodic: [],
        facts: []
      };

      itemRows.forEach(r => {
        if (r.layer === 'preferences') {
          state.preferences[r.id] = {
            id: r.id,
            key: r.key_name || 'custom',
            value: r.category || '',
            text: r.content,
            confidence: r.confidence,
            status: r.status,
            supersededBy: r.superseded_by || undefined,
            savedAt: r.created_at,
            updatedAt: r.updated_at
          };
        } else if (r.layer === 'education') {
          state.education[r.id] = {
            id: r.id,
            text: r.content,
            status: r.status,
            savedAt: r.created_at,
            updatedAt: r.updated_at
          };
        } else {
          state.knowledge.push({
            id: r.id,
            category: r.category || 'knowledge',
            topic: r.key_name || 'General',
            text: r.content,
            keywords: CogniCore.extractTopicKeywords(r.content),
            confidence: r.confidence,
            status: r.status,
            supersededBy: r.superseded_by || undefined,
            savedAt: r.created_at,
            updatedAt: r.updated_at
          });
          if (r.status === 'active') {
            state.facts.push({ id: r.id, text: r.content, savedAt: r.created_at });
          }
        }
      });

      projRows.forEach(p => {
        state.projects[p.slug] = {
          id: p.id,
          slug: p.slug,
          name: p.name,
          description: p.description,
          techStack: JSON.parse(p.tech_stack_json || '[]'),
          currentStage: p.stage,
          pendingTasks: JSON.parse(p.pending_tasks_json || '[]'),
          completedWork: JSON.parse(p.completed_work_json || '[]'),
          technicalDecisions: JSON.parse(p.decisions_json || '[]'),
          knownBugs: JSON.parse(p.bugs_json || '[]'),
          links: JSON.parse(p.links_json || '[]'),
          constraints: JSON.parse(p.constraints_json || '[]'),
          latestUpdate: p.latest_update,
          summary: [JSON.parse(p.tech_stack_json || '[]').length ? `Stack: ${JSON.parse(p.tech_stack_json).join(', ')}` : '', p.latest_update].filter(Boolean).join(' · '),
          status: p.status,
          savedAt: p.created_at,
          updatedAt: p.updated_at
        };
      });

      epRows.forEach(ep => {
        state.episodic.push({
          id: ep.id,
          conversationId: ep.conversation_id,
          topic: ep.topic,
          decisions: JSON.parse(ep.decisions_json || '[]'),
          outcomes: JSON.parse(ep.outcomes_json || '[]'),
          pendingTasks: JSON.parse(ep.pending_tasks_json || '[]'),
          researchRefs: JSON.parse(ep.research_refs_json || '[]'),
          savedAt: ep.saved_at,
          updatedAt: ep.updated_at
        });
      });

      return JSON.stringify(state);
    },
    set(key, valStr) {
      if (!db) throw new Error(_dbUnavailableReason || 'Database unavailable');
      const st = JSON.parse(valStr);
      const today = new Date().toISOString().slice(0, 10);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`
          INSERT INTO users_memory_settings (user_id, enabled, categories_json, active_project_slug, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            enabled = excluded.enabled,
            categories_json = excluded.categories_json,
            active_project_slug = excluded.active_project_slug,
            updated_at = excluded.updated_at
        `).run(userId, st.enabled ? 1 : 0, JSON.stringify(st.categoriesEnabled || {}), st.activeProjectSlug || '', today);

        db.prepare('DELETE FROM memory_items WHERE user_id = ?').run(userId);
        const insItem = db.prepare(`
          INSERT OR REPLACE INTO memory_items (id, user_id, layer, category, key_name, content, confidence, status, superseded_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        Object.values(st.preferences || {}).forEach(p => {
          insItem.run(p.id || `pref_${Date.now()}`, userId, 'preferences', String(p.value || ''), String(p.key || 'custom'), String(p.text || ''), Number(p.confidence || 0.9), String(p.status || 'active'), String(p.supersededBy || ''), String(p.savedAt || today), String(p.updatedAt || today));
        });
        Object.values(st.education || {}).forEach(e => {
          insItem.run(e.id || `edu_${Date.now()}`, userId, 'education', 'education', 'education', String(e.text || ''), 0.9, String(e.status || 'active'), '', String(e.savedAt || today), String(e.updatedAt || today));
        });
        (st.knowledge || []).forEach(kn => {
          insItem.run(kn.id || `kn_${Date.now()}`, userId, 'knowledge', String(kn.category || 'knowledge'), String(kn.topic || 'General'), String(kn.text || ''), Number(kn.confidence || 0.9), String(kn.status || 'active'), String(kn.supersededBy || ''), String(kn.savedAt || today), String(kn.updatedAt || today));
        });

        db.prepare('DELETE FROM memory_projects WHERE user_id = ?').run(userId);
        const insProj = db.prepare(`
          INSERT INTO memory_projects (id, user_id, slug, name, description, tech_stack_json, stage, pending_tasks_json, completed_work_json, decisions_json, bugs_json, links_json, constraints_json, latest_update, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        Object.values(st.projects || {}).forEach(pr => {
          insProj.run(pr.id || `proj_${pr.slug}`, userId, String(pr.slug), String(pr.name || pr.slug), String(pr.description || ''), JSON.stringify(pr.techStack || []), String(pr.currentStage || 'In Development'), JSON.stringify(pr.pendingTasks || []), JSON.stringify(pr.completedWork || []), JSON.stringify(pr.technicalDecisions || []), JSON.stringify(pr.knownBugs || []), JSON.stringify(pr.links || []), JSON.stringify(pr.constraints || []), String(pr.latestUpdate || ''), String(pr.status || 'active'), String(pr.savedAt || today), String(pr.updatedAt || today));
        });

        db.prepare('DELETE FROM memory_episodes WHERE user_id = ?').run(userId);
        const insEp = db.prepare(`
          INSERT INTO memory_episodes (id, user_id, conversation_id, topic, decisions_json, outcomes_json, pending_tasks_json, research_refs_json, saved_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        (st.episodic || []).forEach(ep => {
          insEp.run(ep.id || `ep_${Date.now()}`, userId, String(ep.conversationId || 'chat_default'), String(ep.topic || 'Session'), JSON.stringify(ep.decisions || []), JSON.stringify(ep.outcomes || []), JSON.stringify(ep.pendingTasks || []), JSON.stringify(ep.researchRefs || []), String(ep.savedAt || today), String(ep.updatedAt || today));
        });

        db.exec('COMMIT');
      } catch (txErr) {
        try { db.exec('ROLLBACK'); } catch (e) { }
        throw txErr;
      }
    }
  };
}

function getManagerForUser(userId) {
  const db = getDb();
  if (db) {
    return CogniCore.createMemoryManager(createSqliteBackedAdapter(userId, db), { userId });
  }
  const adapter = {
    get: k => (fallbackMemoryByUser.has(k) ? fallbackMemoryByUser.get(k) : null),
    set: (k, v) => { fallbackMemoryByUser.set(k, v); }
  };
  const mgr = CogniCore.createMemoryManager(adapter, { userId });
  return mgr;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Cogni-User-Id, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0] || 'anon';
  const now = Date.now();
  const recent = (rateHits.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 60) return res.status(429).json({ ok: false, error: 'rate_limited' });
  rateHits.set(ip, [...recent, now]);

  const auth = resolveAuthenticatedUserId(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const payload = req.method === 'GET' ? (req.query || {}) : (req.body || {});
  const action = String(payload.action || 'list').toLowerCase();

  try {
    const db = getDb();
    const degraded = !db;
    const mgr = getManagerForUser(auth.userId);

    if (action === 'list' || action === 'search') {
      const items = mgr.searchMemories(payload.query || '', payload.layer || 'all');
      const st = mgr.load();
      return res.status(200).json({
        ok: true,
        degraded,
        storageEngine: degraded ? 'in_memory_fallback' : 'sqlite',
        userId: auth.userId,
        enabled: st.enabled,
        categoriesEnabled: st.categoriesEnabled,
        activeProjectSlug: st.activeProjectSlug,
        items,
        state: st
      });
    }

    if (action === 'save') {
      const r = mgr.addMemory(String(payload.text || ''), { scope: payload.scope, confidence: payload.confidence });
      return res.status(r.ok ? 200 : 400).json({ ...r, degraded, userId: auth.userId });
    }

    if (action === 'retrieve') {
      const q = String(payload.query || '');
      const analysis = CogniCore.analyzeQuery(q);
      const items = mgr.getRelevantContext(analysis, { query: q });
      return res.status(200).json({ ok: true, degraded, userId: auth.userId, items });
    }

    if (action === 'update') {
      const r = mgr.updateMemoryById(String(payload.id || ''), payload.patch || {});
      return res.status(r.ok ? 200 : 404).json({ ...r, degraded, userId: auth.userId });
    }

    if (action === 'delete') {
      if (payload.id) {
        const r = mgr.deleteMemoryById(String(payload.id));
        return res.status(200).json({ ...r, degraded, userId: auth.userId });
      }
      const r = mgr.forgetMatching(String(payload.target || ''));
      return res.status(200).json({ ok: true, ...r, degraded, userId: auth.userId });
    }

    if (action === 'clear_category') {
      const r = mgr.clearCategory(String(payload.category || 'all'));
      return res.status(200).json({ ...r, degraded, userId: auth.userId });
    }

    if (action === 'settings') {
      if (typeof payload.enabled === 'boolean') mgr.setEnabled(payload.enabled);
      if (payload.category && typeof payload.categoryEnabled === 'boolean') {
        mgr.setCategoryEnabled(payload.category, payload.categoryEnabled);
      }
      return res.status(200).json({ ok: true, degraded, userId: auth.userId, state: mgr.load() });
    }

    if (action === 'summarize_episode') {
      const ep = mgr.recordEpisode(payload.episode || {});
      return res.status(200).json({ ok: true, degraded, userId: auth.userId, episode: ep });
    }

    if (action === 'export') {
      return res.status(200).json({ ok: true, degraded, userId: auth.userId, exportJson: mgr.exportMemories() });
    }

    return res.status(400).json({ ok: false, error: 'Unsupported action' });
  } catch (err) {
    return res.status(200).json({
      ok: false,
      degraded: true,
      storageEngine: 'unavailable_fallback',
      error: err.message || 'Memory service degraded; chat continues normally'
    });
  }
};

module.exports.getManagerForUser = getManagerForUser;
module.exports.resolveAuthenticatedUserId = resolveAuthenticatedUserId;
