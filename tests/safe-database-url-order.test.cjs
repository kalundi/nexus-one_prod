const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('build database scripts keep operational DATABASE_URL first', () => {
  for (const file of [
    'scripts/db-migrate.mjs',
    'scripts/db-check.mjs',
    'scripts/import-training-materials.mjs',
  ]) {
    const source = read(file);
    assert.match(source, /process\.env\.DATABASE_URL\s*\|\|\s*process\.env\.NETLIFY_DB_URL/, file);
    assert.doesNotMatch(source, /process\.env\.NETLIFY_DB_URL\s*\|\|\s*process\.env\.DATABASE_URL/, file);
  }
});

test('migration runner creates missing Supabase-style roles and names failures', () => {
  const source = read('scripts/db-migrate.mjs');
  assert.match(source, /CREATE ROLE \$\{role\} NOLOGIN/);
  assert.match(source, /Migration \$\{file\} failed/);
});

test('WhatsApp capture migration records itself as applied', () => {
  const source = read('database/migrations/999.007_nex_whatsapp_capture.sql');
  assert.match(source, /INSERT INTO schema_migrations\(version,description\)/);
  assert.match(source, /VALUES\('999\.007'/);
});

test('login check has no hardcoded password fallback or hash output', () => {
  const source = read('scripts/_check-login.mjs');
  assert.doesNotMatch(source, /NEXUS_ADMIN_PASSWORD\s*\|\|\s*['"]/);
  assert.doesNotMatch(source, /Stored hash|Expected hash/);
});
