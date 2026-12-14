import { cleanPhotos } from '../src/photo-storage.ts';
import { after, before, test } from 'node:test';
import { sql } from 'kysely';
import assert, { partialDeepStrictEqual as contains } from 'node:assert/strict';
import type {
  HomeInvite,
  Me,
  Person,
  Plan,
  Recipe,
  RecipeSummary,
  RecipeVersion,
  Service,
  ShoppingList,
} from '@feedr/core';
import { app } from '../src/app.ts';
import { createAccessToken } from '../src/auth.ts';
import { db, migrate } from '../src/db.ts';
import * as svc from '../src/service.ts';

/** A test account: its token and the Viewer the service functions take. */
interface Account extends svc.Viewer {
  token: string;
}

const accounts: Account[] = [];
/** Every home a test account has been in, for teardown: a home someone leaves stays behind. */
const homes = new Set<string>();

/** A new account in a home of its own, as sign-up makes it. */
async function signUp(name: string): Promise<Account> {
  const user = (await svc.createAccount(name))!;
  const account = { id: user.id, householdId: user.household_id, token: await createAccessToken(user.id, 'test') };
  accounts.push(account);
  homes.add(account.householdId);
  return account;
}

/** Moves `account` into `host`'s home with an invite, as the app does. */
async function join(account: Account, host: Account) {
  const invite = await callAs<HomeInvite>(host, 'POST', '/home/invites', undefined, 201);
  await callAs(account, 'POST', '/home/join', { code: invite.code });
  account.householdId = host.householdId;
}

let me: Account;
let userId = '';
/** Shares the test account's home, so plans are for two. */
let sam: Account;

before(async () => {
  await migrate();
  me = await signUp('Test');
  userId = me.id;
  sam = await signUp('Sam');
  await join(sam, me);
});
after(async () => {
  const ids = accounts.map((a) => a.id);
  for (const u of await db.selectFrom('users').select('household_id').where('id', 'in', ids).execute()) {
    homes.add(u.household_id);
  }
  await db.deleteFrom('users').where('id', 'in', ids).execute();
  await db
    .deleteFrom('households')
    .where('id', 'in', [...homes])
    .execute();
  await db.destroy();
});

async function callAs<T>(account: Account, method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  assert.equal(res.status, status, `${method} ${path}: ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
const call = <T>(method: string, path: string, body?: unknown, status = 200) =>
  callAs<T>(me, method, path, body, status);
const profileOf = async (account: Account) => (await svc.listPeople(account)).find((p) => p.user_id === account.id)!;

const nutrition = (kcal: number, protein_g: number) => ({
  kcal,
  protein_g,
  carbs_g: 200,
  fat_g: 80,
  saturated_fat_g: 20,
  fibre_g: 30,
  sugar_g: 25,
  salt_g: 6,
  source: 'agent_estimate' as const,
});

test('rejects missing and bad tokens', async () => {
  assert.equal((await app.request('/recipes')).status, 401);
  assert.equal((await app.request('/recipes', { headers: { Authorization: 'Bearer feedr_nope' } })).status, 401);
  assert.equal((await app.request('/health')).status, 200);
});

test('recipe → version → service → plan → shopping', async () => {
  // Each member sets their own profile's targets.
  const ben = await call<Person>('PATCH', `/people/${(await profileOf(me)).id}`, {
    name: 'Ben',
    weight_kg: 80,
    daily_kcal: 2800,
    daily_protein_g: 180,
  });
  const samProfile = await callAs<Person>(sam, 'PATCH', `/people/${(await profileOf(sam)).id}`, {
    daily_kcal: 2000,
    daily_protein_g: 110,
  });

  const recipe = await call<Recipe>(
    'POST',
    '/recipes',
    {
      title: 'Chicken curry',
      source_url: 'https://example.com/curry',
      tags: ['curry', 'batch'],
      original: {
        servings: 4,
        ingredients: [
          { ingredient: 'chicken thigh', aisle: 'Meat', quantity: 800, unit: 'g', raw_text: '800g chicken thighs' },
          { ingredient: 'onion', aisle: 'Produce', quantity: 2, raw_text: '2 onions, sliced', preparation: 'sliced' },
          { ingredient: 'curry powder', aisle: 'Spices', quantity: 2, unit: 'tbsp', raw_text: '2 tbsp curry powder' },
          { ingredient: 'salt', raw_text: 'salt, to taste' },
        ],
        steps: [{ text: 'Brown the chicken.' }, { text: 'Add onions and curry powder.', timer_seconds: 600 }],
        nutrition: nutrition(2200, 180),
      },
    },
    201,
  );
  assert.equal(recipe.versions.length, 1);
  assert.equal(recipe.versions[0]!.label, 'Original');
  assert.equal(recipe.versions[0]!.ingredients[1]!.ingredient, 'onion');

  const targets = await call<{ total_kcal: number }>(
    'GET',
    `/slot-targets?slot=dinner&person_ids=${ben.id},${samProfile.id}`,
  );
  assert.equal(targets.total_kcal, 1680);

  const version = await call<RecipeVersion>(
    'POST',
    `/recipes/${recipe.id}/versions`,
    {
      label: 'Two dinners + two lunches',
      servings: 5,
      notes: 'Whole onions; curry powder 2.5 tbsp',
      based_on_version_id: recipe.versions[0]!.id,
      ingredients: [
        { ingredient: 'Chicken Thigh', quantity: 1000, unit: 'g', raw_text: '1kg chicken thighs' },
        { ingredient: 'onion', quantity: 3, raw_text: '3 onions, sliced' },
        { ingredient: 'curry powder', quantity: 2.5, unit: 'tbsp', raw_text: '2½ tbsp curry powder' },
      ],
      steps: [{ text: 'Brown the chicken in two batches.' }],
      nutrition: nutrition(2910, 230),
    },
    201,
  );
  // Ingredient names are matched case-insensitively and keep their aisle.
  assert.equal(version.ingredients[0]!.ingredient, 'chicken thigh');
  assert.equal(version.ingredients[0]!.aisle, 'Meat');

  const service = await call<Service>(
    'POST',
    '/services',
    {
      version_id: version.id,
      cook_date: '2026-11-02',
      portions: [
        { person_id: ben.id, date: '2026-11-02', slot: 'dinner' },
        { person_id: samProfile.id, date: '2026-11-02', slot: 'dinner' },
        { person_id: ben.id, date: '2026-11-03', slot: 'lunch' },
        { person_id: samProfile.id, date: '2026-11-03', slot: 'lunch' },
      ],
    },
    201,
  );
  // Portions created together can come back in either order within a meal.
  const expected = [
    { person_id: ben.id, date: '2026-11-02', slot: 'dinner', target_kcal: 980 },
    { person_id: samProfile.id, date: '2026-11-02', slot: 'dinner', target_kcal: 700 },
    { person_id: ben.id, date: '2026-11-03', slot: 'lunch', target_kcal: 840 },
    { person_id: samProfile.id, date: '2026-11-03', slot: 'lunch', target_kcal: 600 },
  ];
  assert.equal(service.portions.length, expected.length);
  for (const portion of expected) contains(service.portions, [portion]);
  const shareSum = service.portions.reduce((s, p) => s + p.share, 0);
  assert.ok(Math.abs(shareSum - 1) < 1e-9);
  assert.equal(service.dish_up.meals.length, 2);
  assert.equal(service.dish_up.meals[0]!.slot, 'dinner');
  assert.equal(service.dish_up.meals[0]!.portions[0]!.grams, null);

  const weighed = await call<Service>('PATCH', `/services/${service.id}`, { cooked_weight_g: 2400 });
  const grams = weighed.dish_up.meals.flatMap((m) => m.portions.map((p) => p.grams ?? 0));
  assert.equal(
    grams.reduce((s, g) => s + g, 0),
    2400,
  );

  const plan = await call<Plan>('GET', '/plan?start=2026-11-02&end=2026-11-08');
  assert.equal(plan.days.length, 7);
  const monBen = plan.days[0]!.people.find((p) => p.person_id === ben.id)!;
  assert.equal(monBen.meals.length, 1);
  assert.equal(monBen.meals[0]!.recipe_title, 'Chicken curry');
  assert.ok(Math.abs(monBen.totals.kcal! - (2910 * 980) / 3120) < 0.2);

  // Leftover portion with no person shows as unassigned, then can be assigned.
  const withSpare = await call<Service>('POST', `/services/${service.id}/portions`, [{ target_kcal: 500 }]);
  const spare = withSpare.portions.find((p) => p.person_id === null)!;
  assert.equal((await call<Plan>('GET', '/plan?start=2026-11-02&end=2026-11-08')).unassigned.length, 1);
  await call('PATCH', `/portions/${spare.id}`, { person_id: ben.id, date: '2026-11-04', slot: 'lunch' });
  assert.equal((await call<Plan>('GET', '/plan?start=2026-11-02&end=2026-11-08')).unassigned.length, 0);

  const shopping = await call<ShoppingList>('GET', '/shopping?start=2026-11-01&end=2026-11-07');
  const onion = shopping.items.find((i) => i.ingredient === 'onion')!;
  assert.deepEqual(onion.amounts, [{ quantity: 3, unit: null }]);
  assert.deepEqual(shopping.items.find((i) => i.ingredient === 'chicken thigh')!.amounts, [
    { quantity: 1, unit: 'kg' },
  ]);

  const byVersion = await call<ShoppingList>('GET', `/shopping?version_ids=${recipe.versions[0]!.id},${version.id}`);
  assert.deepEqual(byVersion.items.find((i) => i.ingredient === 'onion')!.amounts, [{ quantity: 5, unit: null }]);
  assert.deepEqual(byVersion.items.find((i) => i.ingredient === 'salt')!.unquantified, ['salt, to taste']);

  // A leftover dated next week shows in next week's plan even though it was cooked this week.
  const dated = await call<Service>('POST', `/services/${service.id}/portions`, [
    { target_kcal: 400, date: '2026-11-09' },
  ]);
  const datedSpare = dated.portions.find((p) => p.date === '2026-11-09')!;
  assert.equal((await call<Plan>('GET', '/plan?start=2026-11-09&end=2026-11-15')).unassigned.length, 1);
  assert.equal((await call<Plan>('GET', '/plan?start=2026-11-02&end=2026-11-08')).unassigned.length, 0);
  await call('DELETE', `/portions/${datedSpare.id}`);

  // A version in use can't be deleted; removing every portion removes the service.
  await call('DELETE', `/versions/${version.id}`, undefined, 400);
  for (const p of withSpare.portions) await call('DELETE', `/portions/${p.id}`);
  await call('GET', `/services/${service.id}`, undefined, 404);
});

test('step ingredient links are stored with a version and read back', async () => {
  const recipe = await call<Recipe>(
    'POST',
    '/recipes',
    {
      title: 'Garlic rice',
      tags: ['dinner'],
      original: {
        servings: 2,
        prep_minutes: 5,
        cook_minutes: 15,
        ingredients: [
          { ingredient: 'garlic', aisle: 'Produce', quantity: 6, unit: 'clove', raw_text: '6 garlic cloves' },
          {
            ingredient: 'basmati rice',
            aisle: 'Rice & pasta',
            quantity: 150,
            unit: 'g',
            raw_text: '150g basmati rice',
          },
        ],
        steps: [
          { text: 'Fry 4 cloves of garlic.', ingredients: [{ line: 0, quantity: 4, unit: 'clove' }] },
          {
            text: 'Add the rice and the rest of the garlic.',
            ingredients: [{ line: 1 }, { line: 0, quantity: 2, unit: 'clove' }],
          },
          { text: 'Serve.' },
        ],
        nutrition: nutrition(900, 20),
      },
    },
    201,
  );
  const version = recipe.versions[0]!;
  const [garlic, rice] = version.ingredients;
  assert.deepEqual(
    version.steps.map((s) => s.ingredients),
    [
      [{ line_id: garlic!.id, quantity: 4, unit: 'clove' }],
      // In ingredient order, whatever order they were given in.
      [
        { line_id: garlic!.id, quantity: 2, unit: 'clove' },
        { line_id: rice!.id, quantity: null, unit: null },
      ],
      [],
    ],
  );

  // Reading the recipe back gives the same links, and the summary carries the minutes.
  const read = await call<Recipe>('GET', `/recipes/${recipe.id}`);
  assert.deepEqual(read.versions[0]!.steps, version.steps);
  const summary = (await call<RecipeSummary[]>('GET', '/recipes?q=garlic rice'))[0]!;
  assert.deepEqual([summary.versions[0]!.prep_minutes, summary.versions[0]!.cook_minutes], [5, 15]);

  // Steps can be replaced on their own; links then index the stored ingredients.
  const updated = await call<RecipeVersion>('PATCH', `/versions/${version.id}`, {
    steps: [{ text: 'Cook the rice.', ingredients: [{ line: 1 }] }],
  });
  assert.deepEqual(updated.steps[0]!.ingredients, [{ line_id: rice!.id, quantity: null, unit: null }]);
  await call('PATCH', `/versions/${version.id}`, { steps: [{ text: 'Cook.', ingredients: [{ line: 2 }] }] }, 400);
  await call('DELETE', `/recipes/${recipe.id}`, undefined, 204);
});

test('plan_services plans a batch atomically', async () => {
  const people = await call<{ id: string }[]>('GET', '/people');
  const recipes = await call<{ versions: { id: string }[] }[]>('GET', '/recipes');
  const versionId = recipes[0]!.versions[0]!.id;
  const rpc = async (args: unknown) => {
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${me.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'plan_services', arguments: args },
      }),
    });
    return ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
  };
  const days = ['2026-12-07', '2026-12-08', '2026-12-09'];
  const ok = await rpc({
    services: days.map((d) => ({
      version_id: versionId,
      cook_date: d,
      portions: [{ person_id: people[0]!.id, date: d, slot: 'breakfast' }],
    })),
  });
  const planned = JSON.parse(ok.content[0]!.text) as { id: string; portions: { kcal: number }[] }[];
  assert.equal(planned.length, 3);
  // One bad service means nothing is planned.
  const bad = await rpc({
    services: [
      { version_id: versionId, cook_date: '2026-12-10', portions: [{ person_id: people[0]!.id, slot: 'breakfast' }] },
      { version_id: '00000000-0000-4000-8000-000000000000', cook_date: '2026-12-10', portions: [{ target_kcal: 100 }] },
    ],
  });
  assert.equal(bad.isError, true);
  const plan = await call<Plan>('GET', '/plan?start=2026-12-07&end=2026-12-10');
  assert.equal(plan.days.filter((d) => d.people.some((p) => p.meals.length)).length, 3);
  for (const s of planned) await call('DELETE', `/services/${s.id}`, undefined, 204);
});

test('cannot read another home’s data', async () => {
  const other = await signUp('Other');
  const recipes = await call<Recipe[]>('GET', '/recipes');
  await callAs(other, 'GET', `/recipes/${recipes[0]!.id}`, undefined, 404);
  assert.deepEqual(await callAs(other, 'GET', '/recipes'), []);
  assert.deepEqual(
    (await callAs<Person[]>(other, 'GET', '/people')).map((p) => p.name),
    ['Other'],
  );
});

test('clearing an account deletes its data but keeps the account, its profile, its tokens and other accounts', async () => {
  const account = await signUp('Clear me');
  const other = account.id;
  const person = await profileOf(account);
  const recipe = await svc.createRecipe(account, {
    title: 'Toast',
    original: {
      servings: 1,
      ingredients: [{ ingredient: 'bread', raw_text: '2 slices bread' }],
      steps: [{ text: 'Toast it.' }],
      nutrition: nutrition(200, 8),
    },
  });
  await svc.planService(account, {
    version_id: recipe.versions[0]!.id,
    cook_date: '2026-12-07',
    portions: [{ person_id: person.id, date: '2026-12-07', slot: 'breakfast' }],
  });
  const before = await svc.accountDataCounts(userId);

  await svc.clearAccountData(other);

  assert.deepEqual(await svc.accountDataCounts(other), { people: 1, recipes: 0, ingredients: 0, services: 0 });
  assert.deepEqual(await svc.accountDataCounts(userId), before);
  await callAs(account, 'GET', '/recipes');
});

test('per-line estimates add up to the batch nutrition', async () => {
  const line = (ingredient: string, kcal: number, protein_g: number) => ({
    ingredient,
    raw_text: ingredient,
    nutrition: { kcal, protein_g, carbs_g: 10, fat_g: 5 },
  });
  const recipe = await svc.createRecipe(me, {
    title: 'Beans on toast',
    original: {
      servings: 1,
      ingredients: [
        { ...line('bread', 160, 6), raw_text: undefined, quantity: 2, unit: 'slice' },
        line('baked beans', 190, 10.5),
      ],
      steps: [{ text: 'Toast the bread and heat the baked beans.', ingredients: [{ line: 0 }, { line: 1 }] }],
    },
  });
  const n = recipe.versions[0]!.nutrition!;
  assert.deepEqual([n.kcal, n.protein_g, n.carbs_g, n.source], [350, 16.5, 20, 'agent_estimate']);
  // A line without text gets one built from its fields; text that's sent is kept.
  assert.deepEqual(
    recipe.versions[0]!.ingredients.map((l) => l.raw_text),
    ['2 slice bread', 'baked beans'],
  );
  // New ingredients without figures would leave the old totals describing other amounts.
  await assert.rejects(
    svc.updateVersion(me, recipe.versions[0]!.id, { ingredients: [{ ingredient: 'bread', raw_text: 'bread' }] }),
    svc.InvalidError,
  );
  await svc.deleteRecipe(me, recipe.id);
});

test('deleting a recipe removes it, unless a planned service uses it', async () => {
  const toast = () =>
    svc.createRecipe(me, {
      title: 'Toast',
      original: {
        servings: 1,
        ingredients: [{ ingredient: 'bread', raw_text: '2 slices bread' }],
        steps: [{ text: 'Toast the bread.', ingredients: [{ line: 0 }] }],
        nutrition: nutrition(200, 8),
      },
    });
  const unused = await toast();
  await svc.deleteRecipe(me, unused.id);
  await assert.rejects(svc.getRecipe(me, unused.id), svc.NotFoundError);

  const planned = await toast();
  const service = await svc.planService(me, {
    version_id: planned.versions[0]!.id,
    cook_date: '2026-12-07',
    portions: [{ target_kcal: 200 }],
  });
  await assert.rejects(svc.deleteRecipe(me, planned.id), svc.InvalidError);
  await svc.deleteService(me, service.id);
  await svc.deleteRecipe(me, planned.id);
});

test('MCP lists tools and calls them', async () => {
  const rpc = async (method: string, params: unknown) => {
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${me.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { result: any };
  };
  const tools = await rpc('tools/list', {});
  const names = tools.result.tools.map((t: { name: string }) => t.name);
  for (const n of ['create_recipe', 'create_recipe_version', 'plan_service', 'get_plan', 'get_shopping_list']) {
    assert.ok(names.includes(n), n);
  }
  const search = await rpc('tools/call', { name: 'search_recipes', arguments: { q: 'curry' } });
  const found = JSON.parse(search.result.content[0].text);
  assert.equal(found[0].title, 'Chicken curry');
  assert.equal(found[0].versions.length, 2);

  // Replacing ingredients alone would drop the steps' links, so the MCP refuses it.
  const recipe = await call<Recipe>('GET', `/recipes/${found[0].id}`);
  const version = recipe.versions[0]!;
  const ingredientsOnly = await rpc('tools/call', {
    name: 'update_recipe_version',
    arguments: { version_id: version.id, ingredients: [{ ingredient: 'rice', raw_text: '200g rice' }] },
  });
  assert.equal(ingredientsOnly.result.isError, true);
  assert.match(ingredientsOnly.result.content[0].text, /Send the steps too/);
  assert.equal(
    (await call<Recipe>('GET', `/recipes/${recipe.id}`)).versions[0]!.ingredients.length,
    version.ingredients.length,
  );

  const bad = await rpc('tools/call', {
    name: 'get_recipe',
    arguments: { recipe_id: '00000000-0000-4000-8000-000000000000' },
  });
  assert.equal(bad.result.isError, true);
});

test('a shared home: invite, join, plan from each other’s cookbooks, shop, leave', async () => {
  const ana = await signUp('Ana');
  const bo = await signUp('Bo');
  // Sign-up makes a home of one, with a profile and no targets.
  const anaMe = await callAs<Me>(ana, 'GET', '/me');
  assert.deepEqual(
    anaMe.home.members.map((m) => m.name),
    ['Ana'],
  );
  assert.equal((await profileOf(ana)).daily_kcal, null);

  const recipe = (title: string, onion: string) => ({
    title,
    original: {
      servings: 2,
      ingredients: [
        {
          ingredient: onion,
          aisle: 'Produce',
          quantity: 1,
          nutrition: { kcal: 40, protein_g: 1, carbs_g: 9, fat_g: 0 },
        },
      ],
      steps: [{ text: `Cook the ${onion.toLowerCase()}.`, ingredients: [{ line: 0 }] }],
    },
  });

  // Bo joins Ana's home. The code works however it's typed, and only once.
  const invite = await callAs<HomeInvite>(ana, 'POST', '/home/invites', undefined, 201);
  const typed = `${invite.code.slice(0, 4).toLowerCase()}-${invite.code.slice(4)}`;
  // Preview names the destination without consuming the code or moving Bo.
  assert.deepEqual(await callAs(bo, 'POST', '/home/preview', { code: typed }), {
    current_home_id: bo.householdId,
    host: 'Ana',
    recipes: 0,
    services: 0,
  });
  assert.equal((await callAs<Me>(bo, 'GET', '/me')).home.id, bo.householdId);
  const home = await callAs<Me['home']>(bo, 'POST', '/home/join', { code: typed });
  bo.householdId = ana.householdId;
  assert.deepEqual(
    home.members.map((m) => m.name),
    ['Ana', 'Bo'],
  );
  assert.ok(home.members.find((m) => m.id === bo.id)?.joined_at);
  await callAs(bo, 'POST', '/home/join', { code: invite.code }, 400);
  const cy = await signUp('Cy');
  await callAs(cy, 'POST', '/home/preview', { code: invite.code }, 400);
  const own = await callAs<HomeInvite>(ana, 'POST', '/home/invites', undefined, 201);
  await callAs(ana, 'POST', '/home/join', { code: own.code }, 400);
  const late = await callAs<HomeInvite>(ana, 'POST', '/home/invites', undefined, 201);
  await db
    .updateTable('invites')
    .set({ expires_at: new Date(Date.now() - 1000) })
    .where('code', '=', late.code)
    .execute();
  await callAs(cy, 'POST', '/home/preview', { code: late.code }, 400);
  await callAs(cy, 'POST', '/home/join', { code: late.code }, 400);
  await callAs(cy, 'POST', '/home/join', undefined, 400);
  // An invite to a home everyone has since left doesn't reopen it.
  const dee = await signUp('Dee');
  const deeInvite = await callAs<HomeInvite>(dee, 'POST', '/home/invites', undefined, 201);
  // Dee's plan stays behind in the home Dee empties, whole.
  const deeHome = { ...dee };
  const deeToast = await svc.createRecipe(dee, recipe('Toast', 'bread'));
  const deePlan = await svc.planService(dee, {
    version_id: deeToast.versions[0]!.id,
    cook_date: '2099-01-01',
    portions: [{ target_kcal: 300 }],
  });
  assert.deepEqual(await callAs(dee, 'POST', '/home/preview', { code: null }), {
    current_home_id: dee.householdId,
    host: null,
    recipes: 1,
    services: 1,
  });
  await join(dee, cy);
  assert.equal((await svc.getService(deeHome, deePlan.id)).portions.length, 1);
  await callAs(await signUp('Eve'), 'POST', '/home/join', { code: deeInvite.code }, 400);

  // Each cookbook stays its owner's. Their onions are separate catalogue rows.
  const soup = await callAs<Recipe>(ana, 'POST', '/recipes', recipe('Onion soup', 'onion'), 201);
  const dal = await callAs<Recipe>(bo, 'POST', '/recipes', recipe('Dal', 'Onion'), 201);
  assert.deepEqual(dal.owner, { id: bo.id, name: 'Bo' });
  const titles = (rs: RecipeSummary[]) => rs.map((r) => r.title).sort();
  assert.deepEqual(titles(await callAs(ana, 'GET', '/recipes')), ['Dal', 'Onion soup']);
  assert.deepEqual(titles(await callAs(ana, 'GET', '/recipes?owner=me')), ['Onion soup']);
  assert.deepEqual(titles(await callAs(ana, 'GET', `/recipes?owner=${bo.id}`)), ['Dal']);
  await callAs(ana, 'GET', '/recipes?owner=nope', undefined, 400);

  // Ana can read Bo's recipe and profile, but not change them.
  await callAs(ana, 'GET', `/recipes/${dal.id}`);
  const dalVersion = dal.versions[0]!.id;
  await callAs(ana, 'PATCH', `/recipes/${dal.id}`, { title: 'Ana’s dal' }, 403);
  await callAs(ana, 'POST', `/recipes/${dal.id}/versions`, { ...recipe('x', 'onion').original, label: 'Big' }, 403);
  await callAs(ana, 'PATCH', `/versions/${dalVersion}`, { label: 'Big' }, 403);
  await callAs(ana, 'DELETE', `/versions/${dalVersion}`, undefined, 403);
  await callAs(ana, 'DELETE', `/recipes/${dal.id}`, undefined, 403); // archives
  await assert.rejects(svc.deleteRecipe(ana, dal.id), svc.ForbiddenError);
  await callAs(ana, 'PATCH', `/people/${(await profileOf(bo)).id}`, { daily_kcal: 1500 }, 403);
  const mcp = await app.request('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ana.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'create_recipe_version',
        arguments: {
          recipe_id: dal.id,
          based_on_version_id: dalVersion,
          ...recipe('x', 'onion').original,
          label: 'Big',
        },
      },
    }),
  });
  const refused = ((await mcp.json()) as { result: { isError: boolean; content: { text: string }[] } }).result;
  assert.equal(refused.isError, true);
  assert.match(refused.content[0]!.text, /Dal" is Bo's recipe/);

  // Without targets, both get the default. Ana plans Bo's dal for both; Bo sees the same plan.
  const targets = await callAs<{ people: { kcal: number; default_kcal: boolean }[] }>(
    ana,
    'GET',
    '/slot-targets?slot=dinner',
  );
  assert.deepEqual(
    targets.people.map((p) => [p.kcal, p.default_kcal]),
    [
      [700, true],
      [700, true],
    ],
  );
  const { today } = (await sql<{ today: string }>`SELECT current_date::text AS today`.execute(db)).rows[0]!;
  const shift = (days: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const [yesterday, tomorrow] = [shift(-1), shift(1)];
  const both = [await profileOf(ana), await profileOf(bo)];
  const plan = (who: Account, versionId: string, date: string) =>
    callAs<Service>(
      who,
      'POST',
      '/services',
      {
        version_id: versionId,
        cook_date: date,
        portions: both.map((p) => ({ person_id: p.id, date, slot: 'dinner' })),
      },
      201,
    );
  const pastDal = await plan(ana, dalVersion, yesterday);
  const futureDal = await plan(ana, dalVersion, tomorrow);
  const futureSoup = await plan(bo, soup.versions[0]!.id, tomorrow);
  const todaySoup = await plan(bo, soup.versions[0]!.id, today);
  const range = `/plan?start=${yesterday}&end=${tomorrow}`;
  assert.deepEqual(await callAs<Plan>(bo, 'GET', range), await callAs<Plan>(ana, 'GET', range));
  const monDinner = (await callAs<Plan>(bo, 'GET', range)).days[0]!.people.map((p) => [p.name, p.meals.length]);
  assert.deepEqual(monDinner, [
    ['Ana', 1],
    ['Bo', 1],
  ]);

  // Two catalogues' onions are one item on the list.
  const list = await callAs<ShoppingList>(bo, 'GET', `/shopping?start=${tomorrow}&end=${tomorrow}`);
  assert.equal(list.home_id, ana.householdId);
  assert.deepEqual(
    list.items.map((i) => [i.ingredient.toLowerCase(), i.amounts]),
    [['onion', [{ quantity: 2, unit: null }]]],
  );

  // Bo also has tomorrow's lunch from yesterday's dal: leftovers, already cooked.
  const leftover = await callAs<Service>(ana, 'POST', `/services/${pastDal.id}/portions`, [
    { person_id: both[1]!.id, date: tomorrow, slot: 'lunch' },
  ]);
  const anaShare = leftover.portions.find((p) => p.person_id === both[0]!.id)!.share;

  // Bo leaves. Ana keeps the past, including Bo's meal; from today, Bo's dal and Bo's portions go.
  const left = await callAs<Me['home']>(bo, 'POST', '/home/leave');
  assert.deepEqual(
    left.members.map((m) => m.name),
    ['Bo'],
  );
  bo.householdId = left.id;
  // Nobody can leave a home of one.
  await callAs(bo, 'POST', '/home/leave', undefined, 400);
  await callAs(ana, 'POST', '/home/leave', undefined, 400);
  const after = await callAs<Plan>(ana, 'GET', range);
  assert.deepEqual(
    after.days.map((d) => d.people.map((p) => [p.name, p.meals.map((m) => m.recipe_title)])),
    [
      [
        ['Ana', ['Dal']],
        ['Bo', ['Dal']],
      ],
      [['Ana', ['Onion soup']]],
      [['Ana', ['Onion soup']]],
    ],
  );
  // Bo's lunch from the cooked dal becomes an unassigned leftover, so what Ana ate is unchanged.
  const kept = await callAs<Service>(ana, 'GET', `/services/${pastDal.id}`);
  assert.equal(kept.portions.find((p) => p.person_id === both[0]!.id)!.share, anaShare);
  assert.equal(kept.portions.filter((p) => p.person_id === null).length, 1);
  // The same for a dish cooked today.
  const cookedToday = await callAs<Service>(ana, 'GET', `/services/${todaySoup.id}`);
  assert.deepEqual(
    cookedToday.portions.map((p) => [p.person_id, p.share]),
    todaySoup.portions.map((p) => [p.person_id === both[1]!.id ? null : p.person_id, p.share]),
  );
  await callAs(ana, 'GET', `/services/${futureDal.id}`, undefined, 404);
  assert.equal((await callAs<Service>(ana, 'GET', `/services/${futureSoup.id}`)).portions.length, 1);
  // Bo starts with an empty plan and keeps their recipes, but can't delete one Ana's past plan uses.
  assert.equal((await callAs<Plan>(bo, 'GET', range)).days.flatMap((d) => d.people.flatMap((p) => p.meals)).length, 0);
  assert.deepEqual(titles(await callAs(bo, 'GET', '/recipes')), ['Dal']);
  await callAs(ana, 'GET', `/recipes/${dal.id}`, undefined, 404);
  await assert.rejects(svc.deleteRecipe(bo, dal.id), /home you've left/);
});

test('only owners attach photos, shared readers can open them, and edits keep the right step', async (t) => {
  const outsider = await signUp('Photo test');
  const make = (title: string) =>
    svc.createRecipe(me, {
      title,
      original: {
        servings: 1,
        ingredients: [],
        nutrition: nutrition(300, 10),
        steps: [{ text: 'Mix.' }, { text: 'Bake.' }],
      },
    });
  const dish = await make('Bread');
  const version = dish.versions[0]!;
  const step = version.steps[1]!;
  const path = `/recipes/${dish.id}/photos`;
  const other = await make('Another dish');
  const image_base64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4z8AAAAMBAQCc479ZAAAAAElFTkSuQmCC';
  const input = { step_id: step.id, caption: 'Golden crust', image_base64 };
  const old = process.env;
  process.env = {
    ...old,
    PHOTO_BUCKET_URL: 'https://photos.example.test',
    REGION: 'auto',
    ACCESS_KEY_ID: 'test',
    SECRET_ACCESS_KEY: 'test',
  };
  t.after(() => {
    process.env = old;
  });
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (req: Request) => {
    if (req.url.includes(dish.id)) writes.push(req.method);
    assert.equal(new URL(req.url).hostname, 'photos.example.test');
    if (req.method === 'PUT') assert.equal(req.headers.get('content-type'), 'image/webp');
    return new Response(null, { status: 204 });
  });
  await callAs(sam, 'POST', path, input, 403);
  await callAs(outsider, 'GET', path, undefined, 404);
  await call('POST', `/recipes/${other.id}/photos`, input, 400);
  await call('POST', path, { ...input, image_base64: 'not a photo' }, 400);
  assert.deepEqual(writes, []);
  const photo = await call<Recipe['photos'][number]>('POST', path, input, 201);
  const copy = await call<RecipeVersion>(
    'POST',
    `/recipes/${dish.id}/versions`,
    {
      ...version,
      label: 'Copy',
      based_on_version_id: version.id,
    },
    201,
  );
  assert.notEqual(copy.steps[1]!.id, step.id);
  const [link] = await callAs<{ url: string; id: string }[]>(sam, 'GET', path);
  assert.equal(link!.id, photo.id);
  assert.equal(new URL(link!.url).searchParams.get('X-Amz-Expires'), '900');
  await call('PATCH', `/versions/${version.id}`, { steps: [{ text: 'Oops.' }] }, 400);
  await call('PATCH', `/versions/${version.id}`, {
    steps: [{ id: step.id, text: 'Bake until golden.' }, { text: 'Serve.' }],
  });
  const read = await svc.getRecipe(sam, dish.id);
  assert.equal(read.versions[0]!.steps[0]!.id, step.id);
  assert.deepEqual(read.photos, [{ id: photo.id, caption: input.caption, step_id: step.id }]);
  await callAs(sam, 'DELETE', path + '/' + photo.id, undefined, 403);
  await call('DELETE', path + '/' + photo.id, undefined, 204);
  await call('POST', path, { image_base64 }, 201);
  await svc.deleteRecipe(me, dish.id);
  await cleanPhotos();
  assert.deepEqual(writes, ['PUT', 'PUT', 'DELETE', 'DELETE']);
});

// TestFlight baseline: release-2026-12-13-8 (f62338d). When support moves on, diff apps/mobile/src
// between release tags and update the requests and fields those screens read. Keep expectations
// independent of current core types and allow extra response fields. No checkout of the tag needed.
// In contains(), an expected [] checks only that the field is an array.
test('released client: preview a home move, find my profile and clear my targets', async () => {
  const host = await signUp('Kit');
  const guest = await signUp('Jo');
  const invite = await callAs<{ code: string; expires_at: string }>(host, 'POST', '/home/invites', {}, 201);
  assert.match(invite.code, /^[A-Z0-9]{8}$/);
  assert.ok(Number.isFinite(Date.parse(invite.expires_at)));
  const joining = { code: invite.code };
  contains(await callAs(guest, 'POST', '/home/preview', joining), {
    current_home_id: guest.householdId,
    host: 'Kit',
    recipes: 0,
    services: 0,
  });
  await callAs(guest, 'POST', '/home/join', joining);

  // ConfirmMove checks /me to recover from a lost response. Account renders the other member's join date.
  type Member = { id: string; joined_at: string };
  const readMe = () => callAs<{ home: { id: string; members: Member[] } }>(guest, 'GET', '/me');
  const account = await readMe();
  contains(account, { id: guest.id, name: 'Jo', home: { id: host.householdId } });
  const other = account.home.members.find((m) => m.id === host.id)!;
  contains(other, { name: 'Kit' });
  assert.ok(Number.isFinite(Date.parse(other.joined_at)));
  contains(account.home.members, [{ id: guest.id, name: 'Jo' }]);

  const people = await callAs<{ id: string; user_id: string }[]>(guest, 'GET', '/people');
  const mine = people.find((p) => p.user_id === guest.id)!;
  const empty = { name: 'Jo', weight_kg: null, daily_kcal: null, daily_protein_g: null };
  contains(mine, { ...empty, slot_split: { breakfast: 0.25, lunch: 0.3, dinner: 0.35, snack: 0.1 } });
  const slot_split = { breakfast: 0.2, lunch: 0.3, dinner: 0.4, snack: 0.1 };
  const targets = { name: 'Jo', weight_kg: 70, daily_kcal: 2200, daily_protein_g: 110, slot_split };
  // The form omits an unchanged split and sends null for each cleared field.
  for (const body of [targets, empty]) {
    await callAs(guest, 'PATCH', `/people/${mine.id}`, body);
    contains(await callAs(guest, 'GET', '/people'), [{ id: mine.id, ...body, slot_split }]);
  }

  const leave = { code: null };
  contains(await callAs(guest, 'POST', '/home/preview', leave), {
    current_home_id: host.householdId,
    host: null,
    recipes: 0,
    services: 0,
  });
  await callAs(guest, 'POST', '/home/leave', leave);
  const { home } = await readMe();
  assert.match(home.id, /\S/);
  assert.notEqual(home.id, host.householdId);
});

test('released client: plan a shared dinner, shop and dish up', async () => {
  const kit = await signUp('Kit');
  const jo = await signUp('Jo');
  await join(jo, kit);
  const recipe = await svc.createRecipe(kit, {
    title: 'Omelette',
    original: {
      servings: 2,
      ingredients: [
        { ingredient: 'egg', quantity: 4, aisle: 'Dairy' },
        { ingredient: 'salt', raw_text: 'To taste' },
      ],
      steps: [{ text: 'Whisk and fry.' }],
      nutrition: nutrition(300, 24),
    },
  });
  const version = recipe.versions[0]!.id;
  const summary = { id: version, servings: 2, kcal: 300, is_original: true };
  contains(await callAs(jo, 'GET', '/recipes'), [
    { id: recipe.id, owner: { id: kit.id }, title: 'Omelette', tags: [], versions: [summary] },
  ]);

  const date = '2026-12-14';
  const people = await callAs<{ id: string }[]>(jo, 'GET', '/people');
  const portions = people.map((p) => ({ person_id: p.id, date, slot: 'dinner' }));
  const request = { version_id: version, cook_date: date, portions };
  const { id } = await callAs<{ id: string }>(jo, 'POST', '/services', request, 201);

  // useWeek reads daily targets from the preceding Sunday and groups dishes by service_id.
  const plan = await callAs<{ days: unknown[] }>(jo, 'GET', '/plan?start=2026-12-13&end=2026-12-20');
  assert.equal(plan.days.length, 8);
  contains(plan.days[0], { date: '2026-12-13', people: [{ name: 'Kit', target_kcal: 2000, meals: [] }] });
  const dish = { recipe_id: recipe.id, recipe_title: 'Omelette', service_id: id };
  const meal = { ...dish, slot: 'dinner', nutrition: { kcal: 150 } };
  for (const name of ['Kit', 'Jo'])
    contains(plan.days[1], { date, people: [{ name, totals: { kcal: 150 }, meals: [meal] }] });
  contains(await callAs(jo, 'GET', `/recipes/${recipe.id}`), {
    versions: [{ id: version, servings: 2, steps: [{ text: 'Whisk and fry.' }] }],
  });

  // Ticks are keyed by the home on the list and the ingredient name.
  const egg = { ingredient: 'egg', aisle: 'Dairy', amounts: [{ quantity: 4, unit: null }] };
  contains(await callAs(jo, 'GET', '/shopping?start=2026-12-14&end=2026-12-20'), {
    home_id: kit.householdId,
    items: [
      { ...egg, unquantified: [], recipes: ['Omelette'], optional: false },
      { ingredient: 'salt', amounts: [], unquantified: ['To taste'] },
    ],
  });

  const path = `/services/${id}`;
  type Dinner = { fraction: string; portions: { portion_id: string; person_name: string }[] };
  const read = () => callAs<{ dish_up: { meals: Dinner[] } }>(jo, 'GET', path);
  const service = await read();
  contains(service, {
    version_id: version,
    version_label: 'Original',
    cook_date: date,
    recipe_title: 'Omelette',
    cooked_weight_g: null,
  });
  const dinner = service.dish_up.meals[0]!;
  assert.match(dinner.fraction, /\S/);
  contains(dinner, { date, slot: 'dinner', share: 1, grams: null, ratio: '1:1' });
  const plates = dinner.portions;
  assert.deepEqual(plates.map((p) => p.person_name).sort(), ['Jo', 'Kit']);
  for (const plate of plates) {
    contains(plate, { share_of_meal: 0.5, grams: null });
    contains(service, { portions: [{ id: plate.portion_id, nutrition: { kcal: 150, protein_g: 12 } }] });
  }

  for (const cooked_weight_g of [400, null]) {
    await callAs(jo, 'PATCH', path, { cooked_weight_g });
    const grams = cooked_weight_g === null ? null : 200;
    contains(await read(), {
      cooked_weight_g,
      dish_up: { meals: [{ grams: cooked_weight_g, portions: [{ grams }, { grams }] }] },
    });
  }

  // The app stays on dish-up until the last removal sends it back to the plan.
  const remove = (plate: string) => callAs(jo, 'DELETE', `/portions/${plate}`);
  contains(await remove(plates[0]!.portion_id), { service: { id } });
  contains(await remove(plates[1]!.portion_id), { service: null });
});
