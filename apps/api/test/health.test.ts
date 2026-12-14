import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import pg from 'pg';
import { errorKind } from '../src/diagnostics.ts';
import { app } from '../src/app.ts';
import { pool } from '../src/db.ts';

after(() => pool.end());

test('readiness fails closed when Postgres is busy, then recovers', { timeout: 5000 }, async () => {
  const clients = await Promise.all(Array.from({ length: pool.options.max }, () => pool.connect()));
  try {
    const responses = await Promise.all([app.request('/health'), app.request('/health')]);
    assert.equal(pool.waitingCount, 1);
    for (const res of responses) {
      assert.equal(res.status, 503);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal((await res.json()).ok, false);
    }
    // Reuse the only available slot so we know the queued probe has finished.
    clients.pop()!.release();
    await pool.query('SELECT 1');
  } finally {
    for (const client of clients) client.release();
  }
  const res = await app.request('/health');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
});

test('diagnostics only expose known error categories and database codes', () => {
  const failure = Object.assign(new Error('private message'), { name: 'private name', code: 'private token' });
  assert.equal(errorKind(failure), 'Error');
  assert.equal(errorKind(Object.assign(failure, { code: 'ECONNREFUSED' })), 'ECONNREFUSED');
  const duplicate = new pg.DatabaseError('private data', 0, 'error');
  duplicate.code = '23505';
  assert.equal(errorKind(duplicate), '23505');
});
