import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { z, ZodError } from 'zod';
import {
  DateRange,
  PersonUpdate,
  PhotoInput,
  PortionInput,
  PortionUpdate,
  RecipeCreate,
  RecipeUpdate,
  ServiceCreate,
  ServiceUpdate,
  Slot,
  VersionInput,
  VersionUpdate,
  type Me,
} from '@feedr/core';
import { authenticate, createAccessToken, mcpOAuth, type AuthUser } from './auth.ts';
import { databaseReady } from './db.ts';
import { handleMcp } from './mcp.ts';
import * as svc from './service.ts';

type Env = { Variables: { user: AuthUser } };

export const app = new Hono<Env>();

app.use(
  '*',
  cors({
    origin: (origin) => origin ?? '*',
    allowHeaders: ['Authorization', 'Content-Type', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
    exposeHeaders: ['WWW-Authenticate'],
  }),
);

app.onError((err, c) => {
  if (err instanceof ZodError) return c.json({ error: 'Invalid request', issues: err.issues }, 400);
  if (err instanceof svc.NotFoundError) return c.json({ error: err.message }, 404);
  if (err instanceof svc.ForbiddenError) return c.json({ error: err.message }, 403);
  if (err instanceof svc.InvalidError) return c.json({ error: err.message }, 400);
  return c.json({ error: 'Internal error' }, 500);
});

const sha = process.env.RAILWAY_GIT_COMMIT_SHA;
export const revision = sha && /^[a-f0-9]{40}$/.test(sha) ? sha : null;

app.get('/health', async (c) => {
  c.header('Cache-Control', 'no-store');
  const ok = await databaseReady();
  return c.json({ ok, revision }, ok ? 200 : 503);
});

// OAuth protected-resource metadata (RFC 9728) for /mcp. A connector finds it from the 401's
// WWW-Authenticate header, then signs in with Clerk, the authorisation server it names.
app.get('/.well-known/oauth-protected-resource/mcp', (c) => {
  const oauth = mcpOAuth();
  if (!oauth) return c.json({ error: 'OAuth is not configured' }, 404);
  return c.json({
    resource: oauth.resource,
    authorization_servers: [oauth.issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: ['profile'],
    resource_name: 'feedr',
  });
});

app.use('*', async (c, next) => {
  const header = c.req.header('Authorization');
  const oauth = c.req.path === '/mcp' ? mcpOAuth() : null;
  const user = await authenticate(header, oauth?.resource);
  if (!user) {
    // Tells an MCP client where to sign in (RFC 9728 §5.1). error= tells it a token it sent was refused.
    if (oauth) {
      const error = header ? 'error="invalid_token", ' : '';
      c.header('WWW-Authenticate', `Bearer ${error}resource_metadata="${oauth.metadataUrl}"`);
    }
    return c.json({ error: 'Unauthorised' }, 401);
  }
  c.set('user', user);
  await next();
});

/** The signed-in account and its home, which every service call takes. */
const viewer = (c: { get: (k: 'user') => AuthUser }) => c.get('user');
const ids = (v: string | undefined) => (v ? v.split(',').filter(Boolean) : undefined);

const uploadLimit = bodyLimit({ maxSize: 9 * 1024 * 1024, onError: (c) => c.json({ error: 'Upload too large' }, 413) });
app.use('/mcp', uploadLimit);
app.use('/recipes/:id/photos', uploadLimit);
app.all('/mcp', (c) => handleMcp(c, c.get('user')));

app.get('/me', async (c) => {
  const user = c.get('user');
  return c.json<Me>({ id: user.id, name: user.name, auth: user.auth, home: await svc.getHome(user) });
});
app.post('/me/tokens', async (c) => {
  const { name } = z
    .object({ name: z.string().min(1).default('Agent token') })
    .parse(await c.req.json().catch(() => ({})));
  return c.json({ token: await createAccessToken(viewer(c).id, name) }, 201);
});

// Homes: invite someone with a code, join with one, or leave for a home of your own.
app.post('/home/invites', async (c) => c.json(await svc.createInvite(viewer(c)), 201));
app.post('/home/preview', async (c) => {
  const { code } = z.object({ code: z.string().min(1).nullable() }).parse(await c.req.json().catch(() => ({})));
  return c.json(await svc.previewHome(viewer(c), code));
});
app.post('/home/join', async (c) => {
  const { code } = z.object({ code: z.string().min(1) }).parse(await c.req.json().catch(() => ({})));
  return c.json(await svc.joinHome(viewer(c), code));
});
app.post('/home/leave', async (c) => c.json(await svc.leaveHome(viewer(c))));

// Profiles: everyone in the home. Each account has one, made at sign-up, and only it can change it.
app.get('/people', async (c) => c.json(await svc.listPeople(viewer(c))));
app.patch('/people/:id', async (c) =>
  c.json(await svc.updatePerson(viewer(c), c.req.param('id'), PersonUpdate.parse(await c.req.json()))),
);

app.get('/ingredients', async (c) => c.json(await svc.listIngredients(viewer(c), c.req.query('q'))));

// The home's cookbook. owner=me, or a member's account id, for one person's recipes.
app.get('/recipes', async (c) =>
  c.json(
    await svc.searchRecipes(viewer(c), { q: c.req.query('q'), tag: c.req.query('tag'), owner: c.req.query('owner') }),
  ),
);
app.post('/recipes', async (c) =>
  c.json(await svc.createRecipe(viewer(c), RecipeCreate.parse(await c.req.json())), 201),
);
app.get('/recipes/:id', async (c) => c.json(await svc.getRecipe(viewer(c), c.req.param('id'))));
app.get('/recipes/:id/photos', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  return c.json(await svc.photoLinks(viewer(c), z.uuid().parse(c.req.param('id'))));
});
app.post('/recipes/:id/photos', async (c) =>
  c.json(await svc.addPhoto(viewer(c), z.uuid().parse(c.req.param('id')), PhotoInput.parse(await c.req.json())), 201),
);
app.delete('/recipes/:id/photos/:photoId', async (c) => {
  await svc.deletePhoto(viewer(c), z.uuid().parse(c.req.param('id')), z.uuid().parse(c.req.param('photoId')));
  return c.body(null, 204);
});
app.patch('/recipes/:id', async (c) =>
  c.json(await svc.updateRecipe(viewer(c), c.req.param('id'), RecipeUpdate.parse(await c.req.json()))),
);
app.delete('/recipes/:id', async (c) => {
  await svc.archiveRecipe(viewer(c), c.req.param('id'));
  return c.body(null, 204);
});
app.post('/recipes/:id/versions', async (c) =>
  c.json(await svc.createVersion(viewer(c), c.req.param('id'), VersionInput.parse(await c.req.json())), 201),
);
app.patch('/versions/:id', async (c) =>
  c.json(await svc.updateVersion(viewer(c), c.req.param('id'), VersionUpdate.parse(await c.req.json()))),
);
app.delete('/versions/:id', async (c) => {
  await svc.deleteVersion(viewer(c), c.req.param('id'));
  return c.body(null, 204);
});

app.get('/slot-targets', async (c) =>
  c.json(await svc.slotTargets(viewer(c), Slot.parse(c.req.query('slot')), ids(c.req.query('person_ids')))),
);

app.get('/plan', async (c) => {
  const { start, end } = DateRange.parse(c.req.query());
  return c.json(await svc.getPlan(viewer(c), start, end));
});

app.post('/services', async (c) =>
  c.json(await svc.planService(viewer(c), ServiceCreate.parse(await c.req.json())), 201),
);
app.get('/services/:id', async (c) => c.json(await svc.getService(viewer(c), c.req.param('id'))));
app.patch('/services/:id', async (c) =>
  c.json(await svc.updateService(viewer(c), c.req.param('id'), ServiceUpdate.parse(await c.req.json()))),
);
app.delete('/services/:id', async (c) => {
  await svc.deleteService(viewer(c), c.req.param('id'));
  return c.body(null, 204);
});
app.post('/services/:id/portions', async (c) =>
  c.json(
    await svc.addPortions(
      viewer(c),
      c.req.param('id'),
      z
        .array(PortionInput)
        .min(1)
        .parse(await c.req.json()),
    ),
  ),
);
app.patch('/portions/:id', async (c) =>
  c.json(await svc.updatePortion(viewer(c), c.req.param('id'), PortionUpdate.parse(await c.req.json()))),
);
app.delete('/portions/:id', async (c) => c.json({ service: await svc.removePortion(viewer(c), c.req.param('id')) }));

app.get('/shopping', async (c) => {
  const versionIds = ids(c.req.query('version_ids'));
  if (versionIds) return c.json(await svc.shoppingList(viewer(c), { version_ids: versionIds }));
  return c.json(await svc.shoppingList(viewer(c), DateRange.parse(c.req.query())));
});
