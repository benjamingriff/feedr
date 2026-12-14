import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { matchedRoutes } from 'hono/route';
import { app, revision } from './app.ts';
import { migrate } from './db.ts';
import { cleanPhotos } from './photo-storage.ts';
import { errorKind } from './diagnostics.ts';

try {
  await migrate();
} catch (error) {
  console.error(JSON.stringify({ event: 'migration_failed', revision, error: errorKind(error) }));
  process.exit(1);
}

const server = new Hono();
server.use(async (c, next) => {
  const start = Date.now();
  await next();
  // Only registered routes. Request URLs and exceptions can contain personal data or credentials.
  const route = matchedRoutes(c).findLast((r) => r.path !== '/*');
  const status = c.res.status;
  const release = c.req.header('X-Feedr-Release');
  const phone =
    release && /^\d{1,10}\/(embedded|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(release)
      ? release
      : undefined;
  const log = status >= 500 ? console.error : console.log;
  log(
    JSON.stringify({
      method: c.req.method,
      route: route?.path,
      status,
      ms: Date.now() - start,
      revision,
      phone,
      error: status >= 500 && c.error ? errorKind(c.error) : undefined,
    }),
  );
});
server.route('/', app);
const port = Number(process.env.PORT ?? 4100);
serve({ fetch: server.fetch, port, hostname: '0.0.0.0' }, () => {
  console.log(`feedr API on http://0.0.0.0:${port} (MCP at /mcp)`);
});

async function sweepPhotos() {
  try {
    await cleanPhotos();
  } catch (error) {
    console.error('Could not clean up photos', errorKind(error));
  }
  setTimeout(sweepPhotos, 60_000).unref();
}
void sweepPhotos();
