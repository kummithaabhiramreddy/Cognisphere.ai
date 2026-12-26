'use strict';

const assert = require('assert');
const Cloud = require('./cloud-storage.js');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  }

  // Save/restore env
  const saved = {
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_STORAGE_BUCKET: process.env.SUPABASE_STORAGE_BUCKET,
  };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  try {
    await test('normalizeTursoHttpBase converts libsql:// and blocks unsafe SSRF targets', () => {
      assert.strictEqual(
        Cloud.normalizeTursoHttpBase('libsql://demo-db.aws-ap-southeast-1.turso.io'),
        'https://demo-db.aws-ap-southeast-1.turso.io'
      );
      assert.strictEqual(Cloud.normalizeTursoHttpBase('http://demo-db.turso.io'), '');
      assert.strictEqual(Cloud.normalizeTursoHttpBase('libsql://127.0.0.1:8080'), '');
      assert.strictEqual(Cloud.normalizeTursoHttpBase('libsql://localhost'), '');
      assert.strictEqual(Cloud.normalizeTursoHttpBase('libsql://169.254.169.254'), '');
      assert.strictEqual(Cloud.normalizeTursoHttpBase('libsql://10.0.0.5'), '');
      assert.strictEqual(Cloud.normalizeTursoHttpBase('https://user:pass@demo-db.turso.io'), '');
    });

    await test('encodeTursoArg & decodeTursoResult round-trip primitive and blob types', () => {
      assert.deepStrictEqual(Cloud.encodeTursoArg(null), { type: 'null' });
      assert.deepStrictEqual(Cloud.encodeTursoArg(42), { type: 'integer', value: '42' });
      assert.deepStrictEqual(Cloud.encodeTursoArg(3.5), { type: 'float', value: 3.5 });
      assert.deepStrictEqual(Cloud.encodeTursoArg(true), { type: 'integer', value: '1' });
      assert.deepStrictEqual(Cloud.encodeTursoArg('hello'), { type: 'text', value: 'hello' });
      const blob = Cloud.encodeTursoArg(Buffer.from('abc'));
      assert.strictEqual(blob.type, 'blob');
      const decoded = Cloud.decodeTursoResult({
        cols: [{ name: 'id' }, { name: 'n' }, { name: 'raw' }, { name: 'empty' }],
        rows: [[
          { type: 'text', value: 'u1' },
          { type: 'integer', value: '7' },
          blob,
          { type: 'null' },
        ]],
        affected_row_count: 1,
      });
      assert.strictEqual(decoded.rowsAffected, 1);
      assert.strictEqual(decoded.rows[0].id, 'u1');
      assert.strictEqual(decoded.rows[0].n, 7);
      assert.strictEqual(decoded.rows[0].raw.toString('utf8'), 'abc');
      assert.strictEqual(decoded.rows[0].empty, null);
    });

    await test('sanitizeObjectKey allows safe nested paths and blocks traversal', () => {
      assert.strictEqual(Cloud.sanitizeObjectKey('users/u1/file_v1.pdf'), 'users/u1/file_v1.pdf');
      assert.throws(() => Cloud.sanitizeObjectKey('../secret.txt'));
      assert.throws(() => Cloud.sanitizeObjectKey('users/../../etc/passwd'));
      assert.throws(() => Cloud.sanitizeObjectKey('users/a\0b.txt'));
      assert.throws(() => Cloud.sanitizeObjectKey(''));
    });

    await test('getCloudStatus reports booleans only and never leaks tokens/keys', () => {
      process.env.TURSO_DATABASE_URL = 'libsql://fake-test-db.turso.io';
      process.env.TURSO_AUTH_TOKEN = 'SUPER_SECRET_TURSO_TOKEN_XYZ';
      process.env.R2_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
      process.env.R2_ACCESS_KEY_ID = 'SUPER_SECRET_R2_KEY_ID';
      process.env.R2_SECRET_ACCESS_KEY = 'SUPER_SECRET_R2_SECRET';
      process.env.R2_BUCKET_NAME = 'cognisphere-uploads';
      const st = Cloud.getCloudStatus();
      assert.strictEqual(st.tursoConfigured, true);
      assert.strictEqual(st.r2Configured, true);
      assert.strictEqual(st.cloudReady, true);
      const serialized = JSON.stringify(st);
      assert.ok(!serialized.includes('SUPER_SECRET'));
    });

    await test('tursoExecute & ensureCloudSchema call /v2/pipeline with Bearer auth', async () => {
      Cloud.resetSchemaCacheForTests();
      const calls = [];
      const mockFetch = async (url, init) => {
        calls.push({ url, init });
        const body = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: body.requests.map((r) =>
              r.type === 'close'
                ? { type: 'ok', response: { type: 'close' } }
                : {
                    type: 'ok',
                    response: {
                      type: 'execute',
                      result: {
                        cols: [{ name: 'ok' }],
                        rows: [[{ type: 'integer', value: '1' }]],
                        affected_row_count: 0,
                      },
                    },
                  }
            ),
          }),
        };
      };
      const one = await Cloud.tursoExecute('SELECT 1 AS ok', [], { fetchImpl: mockFetch });
      assert.strictEqual(one.rows[0].ok, 1);
      assert.strictEqual(calls[0].url, 'https://fake-test-db.turso.io/v2/pipeline');
      assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer SUPER_SECRET_TURSO_TOKEN_XYZ');
      const schemaRes = await Cloud.ensureCloudSchema({ fetchImpl: mockFetch });
      assert.strictEqual(schemaRes.ok, true);
      assert.strictEqual(schemaRes.statementCount, Cloud.CLOUD_SCHEMA_STATEMENTS.length);
      const cachedRes = await Cloud.ensureCloudSchema({ fetchImpl: mockFetch });
      assert.strictEqual(cachedRes.cached, true);
    });

    await test('tursoPipeline surfaces SQL errors cleanly', async () => {
      const mockFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          results: [{ type: 'error', error: { message: 'SQLITE_ERROR: syntax error' } }],
        }),
      });
      await assert.rejects(() => Cloud.tursoExecute('BAD SQL', [], { fetchImpl: mockFetch }), /syntax error/);
    });

    await test('R2 SigV4 PUT/GET/DELETE generate valid AWS4-HMAC-SHA256 headers', async () => {
      const seen = [];
      const mockFetch = async (url, init) => {
        seen.push({ url, method: init.method, headers: init.headers, body: init.body });
        if (init.method === 'GET') {
          return {
            ok: true,
            status: 200,
            headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/pdf' : '') },
            arrayBuffer: async () => Buffer.from('%PDF-test'),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === 'etag' ? '"abc123"' : '') },
        };
      };
      const fixedNow = new Date('2026-12-26T13:30:00.000Z');
      const put = await Cloud.r2PutObject('u1/test.pdf', Buffer.from('%PDF-test'), 'application/pdf', { fetchImpl: mockFetch, now: fixedNow });
      assert.strictEqual(put.ok, true);
      assert.strictEqual(put.sizeBytes, 9);
      assert.match(seen[0].headers.Authorization, /^AWS4-HMAC-SHA256 Credential=SUPER_SECRET_R2_KEY_ID\/20261226\/auto\/s3\/aws4_request/);
      assert.strictEqual(seen[0].headers['x-amz-date'], '20261226T133000Z');
      const got = await Cloud.r2GetObject('u1/test.pdf', { fetchImpl: mockFetch, now: fixedNow });
      assert.strictEqual(got.buffer.toString('utf8'), '%PDF-test');
      const del = await Cloud.r2DeleteObject('u1/test.pdf', { fetchImpl: mockFetch, now: fixedNow });
      assert.strictEqual(del.ok, true);
      assert.strictEqual(seen[2].method, 'DELETE');
    });

    await test('R2 returns 503 when credentials are missing', async () => {
      delete process.env.R2_SECRET_ACCESS_KEY;
      await assert.rejects(() => Cloud.r2PutObject('a.txt', Buffer.from('x')), (e) => e.statusCode === 503);
    });

    await test('Supabase Storage PUT/GET/DELETE work without R2 and never leak service key', async () => {
      process.env.SUPABASE_URL = 'https://demo-proj.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'SUPER_SECRET_SUPABASE_KEY';
      process.env.SUPABASE_STORAGE_BUCKET = 'cognisphere-uploads';
      assert.strictEqual(Cloud.getObjectStorageProvider(), 'supabase');
      assert.strictEqual(Cloud.isCloudReady(), true);
      assert.ok(!JSON.stringify(Cloud.getCloudStatus()).includes('SUPER_SECRET'));
      const seen = [];
      const mockFetch = async (url, init) => {
        seen.push({ url, method: init.method, headers: init.headers });
        if (init.method === 'GET') {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'text/plain' },
            arrayBuffer: async () => Buffer.from('hello-supa'),
          };
        }
        return { ok: true, status: 200, headers: { get: () => '' } };
      };
      const put = await Cloud.cloudPutObject('u1/note.txt', Buffer.from('hello-supa'), 'text/plain', { fetchImpl: mockFetch });
      assert.strictEqual(put.provider, 'supabase');
      assert.strictEqual(seen[0].url, 'https://demo-proj.supabase.co/storage/v1/object/cognisphere-uploads/u1/note.txt');
      assert.strictEqual(seen[0].headers['x-upsert'], 'true');
      const got = await Cloud.cloudGetObject('u1/note.txt', { fetchImpl: mockFetch });
      assert.strictEqual(got.buffer.toString('utf8'), 'hello-supa');
      assert.ok(seen[1].url.includes('/object/authenticated/'));
      const del = await Cloud.cloudDeleteObject('u1/note.txt', { fetchImpl: mockFetch });
      assert.strictEqual(del.ok, true);
      assert.strictEqual(seen[2].method, 'DELETE');
    });

    await test('Supabase Storage rejects SSRF and path traversal keys', async () => {
      process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
      assert.strictEqual(Cloud.isSupabaseStorageConfigured(), false);
      process.env.SUPABASE_URL = 'https://demo-proj.supabase.co';
      await assert.rejects(() => Cloud.supabasePutObject('../escape.txt', Buffer.from('x')), /Unsafe object key/);
    });

    console.log(`\nALL CLOUD STORAGE TESTS PASSED (${passed}/${passed})`);
  } finally {
    restore();
  }
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
