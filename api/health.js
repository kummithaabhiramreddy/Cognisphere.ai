'use strict';

// Vercel serverless health endpoint: GET /api/health
// Exposes ONLY boolean readiness & sanitized provider health (never API keys or secrets).
const chatHandler = require('../ai/chat.js');
const cloudStorage = require('../ai/cloud-storage.js');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET only' });

  let sqliteAvailable = false;
  try {
    const sqlite = require('node:sqlite');
    sqliteAvailable = Boolean(sqlite && sqlite.DatabaseSync);
  } catch (e) {
    sqliteAvailable = false;
  }

  const routerSnapshot = chatHandler && chatHandler.router && typeof chatHandler.router.getHealthSnapshot === 'function'
    ? chatHandler.router.getHealthSnapshot()
    : null;

  return res.status(200).json({
    ok: true,
    service: 'CogniSphere AI Platform',
    version: '2.2.0',
    runtime: process.env.VERCEL ? 'vercel-serverless' : 'node',
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    endpoints: [
      '/api/health',
      '/api/chat',
      '/api/providers',
      '/api/search',
      '/api/research',
      '/api/media',
      '/api/image',
      '/api/memory',
      '/api/multimodal',
      '/api/agent',
      '/api/storage',
      '/api/files',
      '/api/auth',
      '/api/orchestrate',
      '/api/visual-inspect',
    ],
    capabilities: {
      authMode: (process.env.COGNI_AUTH_REQUIRED === '1' || process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') ? 'enforced' : 'local_dev',
      authSecretConfigured: String(process.env.AUTH_SECRET || process.env.COGNI_SESSION_SECRET || '').trim().length >= 16,
      tursoConfigured: cloudStorage.isTursoConfigured(),
      supabaseStorageConfigured: cloudStorage.isSupabaseStorageConfigured(),
      r2Configured: cloudStorage.isR2Configured(),
      objectStorageProvider: cloudStorage.getObjectStorageProvider(),
      cloudStorageReady: cloudStorage.isCloudReady(),
      productionStorageConfigured: Boolean(process.env.VERCEL !== '1' || cloudStorage.isCloudReady() || process.env.COGNI_EXTERNAL_STORAGE_READY),
      sqliteMemory: sqliteAvailable,
      chatProviders: {
        gemini: Boolean(process.env.GEMINI_API_KEY),
        openai: Boolean(process.env.OPENAI_API_KEY),
        anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
        ollama: Boolean(process.env.OLLAMA_URL),
        cognisphereStream: /^https?:\/\//i.test(String(process.env.SEARCH_STREAM_URL || '').trim()),
      },
      searchProviders: {
        brave: Boolean(process.env.BRAVE_SEARCH_API_KEY),
        serper: Boolean(process.env.SERPER_API_KEY),
        bing: Boolean(process.env.BING_SEARCH_API_KEY),
        searxng: Boolean(process.env.SEARXNG_URL),
        openWeb: true,
      },
      mediaProviders: {
        unsplash: Boolean(process.env.UNSPLASH_ACCESS_KEY),
        pexels: Boolean(process.env.PEXELS_API_KEY),
        wikimediaAndMaps: true,
      },
      imageProviders: {
        cloudflare: Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN),
        nvidia: Boolean(process.env.NVIDIA_API_KEY),
        aihorde: true,
        local: /^https?:\/\//i.test(String(process.env.LOCAL_IMAGE_URL || '').trim()),
        puterClientOptional: true,
        freeOnlyEnforced: true,
      },
      deepResearch: true,
      multimodalParser: true,
      autonomousAgent: true,
      orchestrator: true,
      visualWebInspector: true,
    },
    providerRouter: routerSnapshot,
  });
};
