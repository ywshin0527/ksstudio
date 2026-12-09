'use strict';
// 저장소 어댑터: 데이터는 메모리에 올려 두고 바뀔 때마다 DB(또는 파일)에 같이 써요.
//  - DATABASE_URL 이 있으면 Postgres (Render 배포용)
//  - 없으면 JSON 파일 (STORE_FILE, 기본 ./data.json). Render 무료 서버에서는 파일이 사라지니 테스트용이에요.
//  - STORE=memory 이면 저장하지 않아요 (자동 테스트용)
const fs = require('fs');

function memoryStore() {
  return { kind: 'memory', async load() { return []; }, async put() {}, async del() {}, async close() {} };
}

function fileStore(file) {
  let docs = null, timer = null;
  function flush() {
    timer = null;
    try { fs.writeFileSync(file + '.tmp', JSON.stringify(docs)); fs.renameSync(file + '.tmp', file); }
    catch (e) { console.error('file save failed', e.message); }
  }
  function later() { if (!timer) timer = setTimeout(flush, 200); }
  return {
    kind: 'file',
    async load() {
      try { docs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { docs = []; }
      return docs.slice();
    },
    async put(col, id, data) {
      const i = docs.findIndex((d) => d.col === col && d.id === id);
      if (i >= 0) docs[i].data = data; else docs.push({ col, id, data });
      later();
    },
    async del(col, id) { docs = docs.filter((d) => !(d.col === col && d.id === id)); later(); },
    async close() { if (timer) { clearTimeout(timer); flush(); } },
  };
}

function pgStore(url) {
  const { Pool } = require('pg');
  // Render 안쪽 주소(호스트에 점이 없는 dpg-xxxx-a)는 SSL 없이, 바깥 주소는 SSL로 접속해요.
  let ssl = false;
  try { ssl = /\./.test(new URL(url).hostname) ? { rejectUnauthorized: false } : false; } catch (e) {}
  if (process.env.PGSSL === 'on') ssl = { rejectUnauthorized: false };
  if (process.env.PGSSL === 'off') ssl = false;
  const pool = new Pool({ connectionString: url, ssl, max: 4 });
  return {
    kind: 'postgres',
    async load() {
      await pool.query('CREATE TABLE IF NOT EXISTS docs (col text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (col, id))');
      const r = await pool.query('SELECT col, id, data FROM docs');
      return r.rows;
    },
    async put(col, id, data) {
      await pool.query(
        'INSERT INTO docs (col, id, data) VALUES ($1, $2, $3) ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data',
        [col, id, JSON.stringify(data)]
      );
    },
    async del(col, id) { await pool.query('DELETE FROM docs WHERE col = $1 AND id = $2', [col, id]); },
    async close() { await pool.end(); },
  };
}

module.exports = function makeStore() {
  if (process.env.STORE === 'memory') return memoryStore();
  if (process.env.DATABASE_URL) return pgStore(process.env.DATABASE_URL);
  return fileStore(process.env.STORE_FILE || './data.json');
};
