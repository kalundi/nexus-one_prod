import pg from 'pg';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const context = String(process.env.CONTEXT || '').toLowerCase();
const isProduction = context === 'production';

// DATABASE_URL is the operational Nexus database and must stay first.
// NETLIFY_DB_URL currently points at the nexusmt project's seed database;
// preferring it would hide live Dispatch data. It is only a fallback for
// environments that have no DATABASE_URL configured.
const connectionString = process.env.DATABASE_URL || process.env.NETLIFY_DB_URL;
if (!connectionString) throw Error('Set DATABASE_URL or NETLIFY_DB_URL');
if (isProduction && /(localhost|127\.0\.0\.1|host\.docker\.internal)/i.test(connectionString)) {
  throw Error('Refusing to run production migration against a local database endpoint.');
}

const pool = new pg.Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
});

async function ensureSupabaseStyleRoles() {
  // Several migrations revoke privileges from Supabase-style roles. Those
  // roles do not exist on Netlify Database, so create them as NOLOGIN roles
  // with no privileges before any migration runs.
  for (const role of ['anon', 'authenticated']) {
    const found = await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if (found.rowCount) continue;
    try {
      await pool.query(`CREATE ROLE ${role} NOLOGIN`);
      console.log('created missing role', role);
    } catch (error) {
      if (error?.code === '42501') {
        console.warn(`Could not create missing role ${role}: insufficient privilege`);
        continue;
      }
      throw error;
    }
  }
}

try {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations(version varchar(64) PRIMARY KEY,description text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())',
  );
  await ensureSupabaseStyleRoles();

  const files = (await readdir('database/migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const version = file.split('_')[0];
    const found = await pool.query('SELECT 1 FROM schema_migrations WHERE version = $1', [version]);
    if (found.rowCount) {
      console.log('skip', version);
      continue;
    }

    try {
      await pool.query(await readFile(path.join('database/migrations', file), 'utf8'));
    } catch (error) {
      error.message = `Migration ${file} failed: ${error.message}`;
      throw error;
    }
    console.log('applied', version);
  }
} finally {
  await pool.end();
}
