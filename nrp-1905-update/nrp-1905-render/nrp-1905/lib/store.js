// Storage: the whole game state is one JSONB row in Neon (Postgres).  LOCAL_DB_FILE is only for testing without a database.
const fs = require('fs');
module.exports = async function openStore() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
    pool.on('error', e => console.error('db', e.message));
    await pool.query('create table if not exists kv(key text primary key, value jsonb not null)');
    return {
      async load() { const x = await pool.query("select value from kv where key='db'"); return x.rows[0] ? x.rows[0].value : null },
      async save(s) { await pool.query("insert into kv(key,value) values('db',$1) on conflict(key) do update set value=excluded.value", [s]) }
    };
  }
  if (process.env.LOCAL_DB_FILE) {
    const f = process.env.LOCAL_DB_FILE;
    return { async load() { return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null }, async save(s) { fs.writeFileSync(f, s) } };
  }
  console.error('Set DATABASE_URL to your Neon connection string'); process.exit(1);
};
