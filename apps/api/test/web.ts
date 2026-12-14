import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { app } from '../src/app.ts';
import { db } from '../src/db.ts';

export default async function setup() {
  const cwd = process.env.FEEDR_E2E_DIR;
  if (!cwd) throw new Error('Run pnpm verify:e2e to provision the test database and web build.');
  const root = cwd + '/dist';
  const web = new Hono()
    .route('/api', app)
    .use(serveStatic({ root }))
    .get('*', serveStatic({ path: root + '/index.html' }));
  const server = serve({ fetch: web.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  process.env.FEEDR_WEB_URL = `http://127.0.0.1:${address.port}`;
  const close = async () => {
    server.close();
    await db.destroy();
  };
  try {
    execFileSync('node_modules/.bin/expo', ['export', '--platform', 'web'], {
      cwd,
      stdio: 'inherit',
      env: {
        ...process.env,
        // Metro caches the absolute Expo Router app directory across exports.
        TMPDIR: cwd,
        EXPO_NO_DOTENV: '1',
        EXPO_OFFLINE: '1',
        EXPO_PUBLIC_API_URL: process.env.FEEDR_WEB_URL + '/api',
        EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: 'local',
      },
    });
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
