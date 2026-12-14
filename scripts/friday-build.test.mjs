import assert from 'node:assert/strict';
import test from 'node:test';
import { needsBuild } from './friday-build.mjs';

const now = Date.parse('2026-12-11T22:00Z');
const finished = (...submissions) => ({ status: 'FINISHED', submissions });
const submitted = { status: 'FINISHED', completedAt: '2026-12-01T12:00Z' };

test('only a successful submission counts, and work in progress blocks a duplicate', () => {
  const failed = finished({ status: 'ERRORED' });
  assert.ok(needsBuild([failed, finished()], now));
  assert.ok(!needsBuild([failed, finished(submitted)], now));
  assert.ok(!needsBuild([finished({ status: 'IN_QUEUE' })], now));
  assert.ok(!needsBuild([{ status: 'IN_PROGRESS' }], now));
});

test('renew within 14 days of Apple expiry, falling back to 90 days from submission', () => {
  const apple = { processingState: 'VALID', expirationDate: '2026-12-25T22:00Z' };
  const upload = { uploadState: 'COMPLETE', appStoreConnectBuild: apple };
  const build = finished({ ...submitted, appStoreConnectBuildUpload: upload });
  assert.ok(!needsBuild([build], now - 1));
  assert.ok(needsBuild([build], now));
  assert.ok(needsBuild([finished({ ...submitted, completedAt: '2026-09-01T12:00Z' })], now));
});
