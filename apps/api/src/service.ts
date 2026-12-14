import { randomInt, randomUUID } from 'node:crypto';
import { sql, type Selectable, type Transaction } from 'kysely';
import {
  DEFAULT_DAILY_KCAL,
  DEFAULT_SLOT_SPLIT,
  NUTRIENT_KEYS,
  SLOTS,
  addNutrition,
  aggregateShopping,
  dishUpGuide,
  emptyTotals,
  scaleNutrition,
  sharesFromTargets,
  slotTarget,
  type Home,
  type HomeInvite,
  type HomePreview,
  type IngredientLine,
  type NutritionInput,
  type NutritionTotals,
  type PhotoInput,
  type Person,
  type Plan,
  type PlanDay,
  type Portion,
  type PortionInput,
  type Recipe,
  type RecipeCreate,
  type RecipeSummary,
  type RecipeVersion,
  type Service,
  type ServiceCreate,
  type ShoppingList,
  type Slot,
  type VersionInput,
  type VersionUpdate,
} from '@feedr/core';
import { z } from 'zod';
import type { PersonUpdate, PortionUpdate, RecipeUpdate, ServiceUpdate } from '@feedr/core';
import { encodePhoto, photoStorage } from './photo-storage.ts';
import { db, type DB } from './db.ts';

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
  }
}
export class InvalidError extends Error {}
/** The row is visible to the viewer, but it's another member's to change. */
export class ForbiddenError extends Error {}

type Db = typeof db | Transaction<DB>;

/**
 * Who's asking: their account, and the home whose plan they share. Every function here takes one.
 * Anyone in a home can see its members' recipes and profiles, but only the owner can change them;
 * the plan and shopping list belong to the home.
 */
export interface Viewer {
  id: string;
  householdId: string;
}

/* ---------------------------------- People --------------------------------- */

function toPerson(row: Selectable<DB['people']>): Person {
  return {
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    weight_kg: row.weight_kg,
    daily_kcal: row.daily_kcal,
    daily_protein_g: row.daily_protein_g,
    slot_split: row.slot_split,
  };
}

/** The profile of everyone in the viewer's home, one per account, oldest account first. */
export async function listPeople(viewer: Viewer, trx: Db = db): Promise<Person[]> {
  const rows = await trx
    .selectFrom('people as p')
    .innerJoin('users as u', 'u.id', 'p.user_id')
    .selectAll('p')
    .where('u.household_id', '=', viewer.householdId)
    .where('p.archived_at', 'is', null)
    .orderBy('u.created_at')
    .execute();
  return rows.map(toPerson);
}

/** The viewer's own profile. Every account has one from sign-up. */
export async function myProfile(viewer: Viewer): Promise<Person> {
  const person = (await listPeople(viewer)).find((p) => p.user_id === viewer.id);
  if (!person) throw new NotFoundError('Profile');
  return person;
}

/** Changes a profile. Anyone in the home can read it, but only its owner can change it. */
export async function updatePerson(viewer: Viewer, id: string, input: z.infer<typeof PersonUpdate>): Promise<Person> {
  const person = (await listPeople(viewer)).find((p) => p.id === id);
  if (!person) throw new NotFoundError('Person');
  if (person.user_id !== viewer.id)
    throw new ForbiddenError(`This is ${person.name}'s profile. Only they can change it.`);
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('people')
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.weight_kg !== undefined && { weight_kg: input.weight_kg }),
        ...(input.daily_kcal !== undefined && { daily_kcal: input.daily_kcal }),
        ...(input.daily_protein_g !== undefined && { daily_protein_g: input.daily_protein_g }),
        ...(input.slot_split !== undefined && { slot_split: JSON.stringify(input.slot_split) }),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    // The account goes by its profile's name.
    if (input.name !== undefined) {
      await trx.updateTable('users').set({ name: input.name }).where('id', '=', viewer.id).execute();
    }
    return toPerson(row);
  });
}

/** Each person's calorie and protein target for a meal slot. */
export async function slotTargets(viewer: Viewer, slot: Slot, personIds?: string[]) {
  const people = (await listPeople(viewer)).filter((p) => !personIds?.length || personIds.includes(p.id));
  if (personIds?.length && people.length !== personIds.length) throw new NotFoundError('Person');
  const targets = people.map((p) => ({ person_id: p.id, name: p.name, ...slotTarget(p, slot) }));
  return {
    slot,
    people: targets,
    total_kcal: targets.reduce((s, t) => s + t.kcal, 0),
    total_protein_g: targets.every((t) => t.protein_g != null)
      ? targets.reduce((s, t) => s + (t.protein_g ?? 0), 0)
      : null,
  };
}

/* -------------------------------- Ingredients ------------------------------- */

/**
 * Ingredient names from the catalogues of everyone in the home, one per name, so agents reuse each
 * other's spellings. Where two members have a name, the viewer's own row is the one returned.
 */
export async function listIngredients(viewer: Viewer, q?: string) {
  const { rows } = await sql<{ id: string; name: string; aisle: string | null }>`
    SELECT DISTINCT ON (lower(i.name)) i.id, i.name, i.aisle
    FROM ingredients i JOIN users u ON u.id = i.user_id
    WHERE u.household_id = ${viewer.householdId} ${q ? sql`AND i.name ILIKE ${`%${q}%`}` : sql``}
    ORDER BY lower(i.name), i.user_id = ${viewer.id} DESC, i.created_at`.execute(db);
  return rows;
}

async function upsertIngredient(trx: Db, userId: string, name: string, aisle: string | null | undefined) {
  const { rows } = await sql<{ id: string }>`
    INSERT INTO ingredients (user_id, name, aisle) VALUES (${userId}, ${name.trim()}, ${aisle ?? null})
    ON CONFLICT (user_id, lower(name)) DO UPDATE SET aisle = COALESCE(ingredients.aisle, EXCLUDED.aisle)
    RETURNING id`.execute(trx);
  return rows[0]!.id;
}

/* ---------------------------------- Recipes --------------------------------- */

/** Recipes the viewer can see: those of everyone in their home, each with its owner's profile name. */
function recipesInHome(trx: Db, viewer: Viewer) {
  return trx
    .selectFrom('recipes as r')
    .innerJoin('users as u', 'u.id', 'r.user_id')
    .leftJoin('people as owner', (join) =>
      join.onRef('owner.user_id', '=', 'r.user_id').on('owner.archived_at', 'is', null),
    )
    .selectAll('r')
    .select(sql<string>`coalesce(owner.name, u.name)`.as('owner_name'))
    .where('u.household_id', '=', viewer.householdId);
}

type RecipeRow = Selectable<DB['recipes']> & { owner_name: string };

/** A recipe the viewer can see, to read or plan. Writes use myRecipe. */
async function homeRecipe(trx: Db, viewer: Viewer, recipeId: string): Promise<RecipeRow> {
  const recipe = await recipesInHome(trx, viewer).where('r.id', '=', recipeId).executeTakeFirst();
  if (!recipe) throw new NotFoundError('Recipe');
  return recipe;
}

/** Refuses a change to another member's recipe, saying whose it is and what the viewer can still do. */
export function assertMine(viewer: Viewer, recipe: { title: string; owner: { id: string; name: string } }) {
  if (recipe.owner.id === viewer.id) return;
  throw new ForbiddenError(
    `"${recipe.title}" is ${recipe.owner.name}'s recipe, so only they can change it or add versions. You can plan its versions as they are.`,
  );
}

/** A recipe the viewer owns, to change. */
async function myRecipe(trx: Db, viewer: Viewer, recipeId: string): Promise<RecipeRow> {
  const recipe = await homeRecipe(trx, viewer, recipeId);
  assertMine(viewer, { title: recipe.title, owner: { id: recipe.user_id, name: recipe.owner_name } });
  return recipe;
}

/** A version of a recipe the viewer can see. */
async function homeVersion(trx: Db, viewer: Viewer, versionId: string) {
  const version = await trx
    .selectFrom('recipe_versions as v')
    .innerJoin('recipes as r', 'r.id', 'v.recipe_id')
    .innerJoin('users as u', 'u.id', 'r.user_id')
    .select(['v.id', 'v.recipe_id'])
    .where('v.id', '=', versionId)
    .where('u.household_id', '=', viewer.householdId)
    .executeTakeFirst();
  if (!version) throw new NotFoundError('Version');
  return version;
}

/** A version of a recipe the viewer owns. */
async function myVersion(trx: Db, viewer: Viewer, versionId: string) {
  const version = await homeVersion(trx, viewer, versionId);
  await myRecipe(trx, viewer, version.recipe_id);
  return version;
}

async function loadVersions(trx: Db, versionIds: string[]): Promise<Map<string, RecipeVersion>> {
  const out = new Map<string, RecipeVersion>();
  if (!versionIds.length) return out;
  const [versions, ingredients, steps, stepIngredients, nutrition] = await Promise.all([
    trx.selectFrom('recipe_versions').selectAll().where('id', 'in', versionIds).execute(),
    trx
      .selectFrom('recipe_ingredients as ri')
      .innerJoin('ingredients as i', 'i.id', 'ri.ingredient_id')
      .selectAll('ri')
      .select(['i.name as ingredient', 'i.aisle'])
      .where('ri.version_id', 'in', versionIds)
      .orderBy('ri.position')
      .execute(),
    trx.selectFrom('recipe_steps').selectAll().where('version_id', 'in', versionIds).orderBy('position').execute(),
    trx
      .selectFrom('step_ingredients as si')
      .innerJoin('recipe_ingredients as ri', 'ri.id', 'si.ingredient_line_id')
      .select(['si.step_id', 'si.ingredient_line_id as line_id', 'si.quantity', 'si.unit'])
      .where('ri.version_id', 'in', versionIds)
      .orderBy('ri.position')
      .execute(),
    trx.selectFrom('nutrition').selectAll().where('version_id', 'in', versionIds).execute(),
  ]);
  for (const v of versions) {
    const n = nutrition.find((x) => x.version_id === v.id);
    out.set(v.id, {
      id: v.id,
      recipe_id: v.recipe_id,
      label: v.label,
      servings: v.servings,
      notes: v.notes,
      is_original: v.is_original,
      based_on_version_id: v.based_on_version_id,
      prep_minutes: v.prep_minutes,
      cook_minutes: v.cook_minutes,
      created_at: v.created_at.toISOString(),
      nutrition: n
        ? {
            kcal: n.kcal,
            protein_g: n.protein_g,
            carbs_g: n.carbs_g,
            fat_g: n.fat_g,
            saturated_fat_g: n.saturated_fat_g,
            fibre_g: n.fibre_g,
            sugar_g: n.sugar_g,
            salt_g: n.salt_g,
            extra: n.extra,
            source: n.source,
            notes: n.notes,
          }
        : null,
      ingredients: ingredients
        .filter((i) => i.version_id === v.id)
        .map((i): IngredientLine => ({
          id: i.id,
          ingredient_id: i.ingredient_id,
          ingredient: i.ingredient,
          aisle: i.aisle,
          quantity: i.quantity,
          unit: i.unit,
          raw_text: i.raw_text,
          preparation: i.preparation,
          section: i.section,
          optional: i.optional,
        })),
      steps: steps
        .filter((s) => s.version_id === v.id)
        .map((s) => ({
          id: s.id,
          position: s.position,
          text: s.text,
          section: s.section,
          timer_seconds: s.timer_seconds,
          ingredients: stepIngredients
            .filter((i) => i.step_id === s.id)
            .map(({ line_id, quantity, unit }) => ({ line_id, quantity, unit })),
        })),
    });
  }
  return out;
}

async function writeVersionContents(
  trx: Db,
  userId: string,
  versionId: string,
  input: Pick<VersionUpdate, 'ingredients' | 'steps' | 'nutrition'>,
) {
  if (input.ingredients) {
    await trx.deleteFrom('recipe_ingredients').where('version_id', '=', versionId).execute();
    let position = 0;
    for (const line of input.ingredients) {
      const ingredientId = await upsertIngredient(trx, userId, line.ingredient, line.aisle);
      await trx
        .insertInto('recipe_ingredients')
        .values({
          version_id: versionId,
          position: position++,
          ingredient_id: ingredientId,
          quantity: line.quantity ?? null,
          unit: line.unit ?? null,
          raw_text: lineText(line),
          preparation: line.preparation ?? null,
          section: line.section ?? null,
          optional: line.optional ?? false,
        })
        .execute();
    }
  }
  if (input.steps) {
    // Explicit IDs keep photos with their step, including across reorders. Never guess by position.
    const old = await trx
      .selectFrom('recipe_steps')
      .select('id')
      .where('version_id', '=', versionId)
      .forUpdate()
      .execute();
    const removed = new Set(old.map((s) => s.id));
    const stepRows: { id: string; position: number }[] = [];
    const inserts = [];
    for (const [position, s] of input.steps.entries()) {
      const values = { position, text: s.text, section: s.section ?? null, timer_seconds: s.timer_seconds ?? null };
      if (s.id) {
        if (!removed.delete(s.id))
          throw new InvalidError('Use each existing step id from this version once. Omit id for new steps.');
        await trx.updateTable('recipe_steps').set(values).where('id', '=', s.id).execute();
        await trx.deleteFrom('step_ingredients').where('step_id', '=', s.id).execute();
        stepRows.push({ id: s.id, position });
      } else {
        inserts.push({ version_id: versionId, ...values });
      }
    }
    if (removed.size) {
      const photo = await trx
        .selectFrom('recipe_photos')
        .select('step_id')
        .where('step_id', 'in', [...removed])
        .executeTakeFirst();
      if (photo)
        throw new InvalidError(`Keep step id ${photo.step_id} to preserve its photos, or delete its photos first.`);
      await trx
        .deleteFrom('recipe_steps')
        .where('id', 'in', [...removed])
        .execute();
    }
    if (inserts.length)
      stepRows.push(...(await trx.insertInto('recipe_steps').values(inserts).returning(['id', 'position']).execute()));
    await writeStepIngredients(trx, versionId, input.steps, stepRows);
  }
  const nutrition = input.nutrition ?? (input.ingredients && lineTotals(input.ingredients));
  // New ingredients without figures would leave the old batch nutrition describing other amounts.
  if (input.ingredients && !nutrition) {
    throw new InvalidError('Give nutrition, or a nutrition estimate on every ingredient line');
  }
  if (nutrition) await writeNutrition(trx, versionId, nutrition);
}

/**
 * The line as text: what was sent, or for a measured line without it, built from its fields. The
 * app shows it only when there's no quantity. The MCP drops it on measured lines, so agents' text
 * can't disagree with the amounts.
 */
function lineText(line: VersionInput['ingredients'][number]): string {
  if (line.raw_text) return line.raw_text;
  if (line.quantity == null) return line.ingredient;
  const amount = `${line.quantity}${line.unit ? ` ${line.unit}` : ''}`;
  return `${amount} ${line.ingredient}${line.preparation ? `, ${line.preparation}` : ''}`;
}

/** The batch nutrition from per-line estimates, or undefined unless every line has one. */
function lineTotals(lines: VersionInput['ingredients']): NutritionInput | undefined {
  if (!lines.length || !lines.every((l) => l.nutrition)) return undefined;
  const sum = (k: 'kcal' | 'protein_g' | 'carbs_g' | 'fat_g') =>
    Math.round(lines.reduce((total, l) => total + l.nutrition![k], 0) * 10) / 10;
  return {
    kcal: Math.round(sum('kcal')),
    protein_g: sum('protein_g'),
    carbs_g: sum('carbs_g'),
    fat_g: sum('fat_g'),
    source: 'agent_estimate',
  };
}

/** Links steps to the version's ingredient lines. `line` is an index into the lines as they are stored now. */
async function writeStepIngredients(
  trx: Db,
  versionId: string,
  steps: VersionInput['steps'],
  stepRows: { id: string; position: number }[],
) {
  if (!steps.some((s) => s.ingredients?.length)) return;
  const lines = await trx
    .selectFrom('recipe_ingredients')
    .select('id')
    .where('version_id', '=', versionId)
    .orderBy('position')
    .execute();
  const links = steps.flatMap((step, position) => {
    const stepId = stepRows.find((r) => r.position === position)!.id;
    // Keyed by line, so naming a line twice in one step keeps the last amount.
    const byLine = new Map<
      string,
      { step_id: string; ingredient_line_id: string; quantity: number | null; unit: string | null }
    >();
    for (const link of step.ingredients ?? []) {
      const line = lines[link.line];
      if (!line)
        throw new InvalidError(
          `Step ${position + 1} links ingredient ${link.line}, but there are ${lines.length} ingredients`,
        );
      byLine.set(line.id, {
        step_id: stepId,
        ingredient_line_id: line.id,
        quantity: link.quantity ?? null,
        unit: link.unit ?? null,
      });
    }
    return [...byLine.values()];
  });
  await trx.insertInto('step_ingredients').values(links).execute();
}

async function writeNutrition(trx: Db, versionId: string, n: NutritionInput) {
  const values = {
    kcal: n.kcal,
    protein_g: n.protein_g,
    carbs_g: n.carbs_g,
    fat_g: n.fat_g,
    saturated_fat_g: n.saturated_fat_g ?? null,
    fibre_g: n.fibre_g ?? null,
    sugar_g: n.sugar_g ?? null,
    salt_g: n.salt_g ?? null,
    extra: JSON.stringify(n.extra ?? {}),
    source: n.source,
    notes: n.notes ?? null,
  };
  await trx
    .insertInto('nutrition')
    .values({ version_id: versionId, ...values })
    .onConflict((oc) => oc.column('version_id').doUpdateSet(values))
    .execute();
}

async function insertVersion(
  trx: Db,
  userId: string,
  recipeId: string,
  input: VersionInput,
  isOriginal: boolean,
): Promise<string> {
  if (input.based_on_version_id) {
    const base = await trx
      .selectFrom('recipe_versions')
      .select('id')
      .where('id', '=', input.based_on_version_id)
      .where('recipe_id', '=', recipeId)
      .executeTakeFirst();
    if (!base) {
      const versions = await trx
        .selectFrom('recipe_versions')
        .select(['id', 'label'])
        .where('recipe_id', '=', recipeId)
        .execute();
      throw new InvalidError(
        versions.length
          ? `based_on_version_id isn't a version of this recipe. Use one of: ${versions.map((v) => `${v.id} (${v.label})`).join(', ')}`
          : 'Leave based_on_version_id out of the original version.',
      );
    }
  }
  const { id } = await trx
    .insertInto('recipe_versions')
    .values({
      recipe_id: recipeId,
      label: input.label,
      servings: input.servings,
      notes: input.notes ?? null,
      is_original: isOriginal,
      based_on_version_id: input.based_on_version_id ?? null,
      prep_minutes: input.prep_minutes ?? null,
      cook_minutes: input.cook_minutes ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await writeVersionContents(trx, userId, id, input);
  await trx.updateTable('recipes').set({ updated_at: new Date() }).where('id', '=', recipeId).execute();
  return id;
}

function recipeFields(r: RecipeRow) {
  return {
    id: r.id,
    owner: { id: r.user_id, name: r.owner_name },
    title: r.title,
    description: r.description,
    kind: r.kind,
    tags: r.tags,
    image_url: r.image_url,
    source_url: r.source_url,
    source_name: r.source_name,
    updated_at: r.updated_at.toISOString(),
  };
}

/** The home's cookbook: everyone's recipes, or one member's with owner ('me' or their account id). */
export async function searchRecipes(
  viewer: Viewer,
  opts: { q?: string; tag?: string; owner?: string; include_archived?: boolean } = {},
): Promise<RecipeSummary[]> {
  let query = recipesInHome(db, viewer).orderBy('r.updated_at', 'desc');
  if (!opts.include_archived) query = query.where('r.archived_at', 'is', null);
  if (opts.owner && opts.owner !== 'me' && !z.uuid().safeParse(opts.owner).success) {
    throw new InvalidError('owner is "me" or a member\'s user_id from list_people');
  }
  if (opts.owner) query = query.where('r.user_id', '=', opts.owner === 'me' ? viewer.id : opts.owner);
  if (opts.q) {
    const q = `%${opts.q}%`;
    query = query.where((eb) =>
      eb.or([
        eb('r.title', 'ilike', q),
        eb('r.description', 'ilike', q),
        eb(sql`array_to_string(r.tags, ' ')`, 'ilike', q),
      ]),
    );
  }
  if (opts.tag) query = query.where(sql<boolean>`${opts.tag} = ANY(r.tags)`);
  const recipes = await query.execute();
  if (!recipes.length) return [];
  const versions = await db
    .selectFrom('recipe_versions as v')
    .leftJoin('nutrition as n', 'n.version_id', 'v.id')
    .select([
      'v.id',
      'v.recipe_id',
      'v.label',
      'v.servings',
      'v.is_original',
      'v.prep_minutes',
      'v.cook_minutes',
      'n.kcal',
    ])
    .where(
      'v.recipe_id',
      'in',
      recipes.map((r) => r.id),
    )
    .orderBy('v.is_original', 'desc')
    .orderBy('v.created_at')
    .execute();
  return recipes.map((r) => ({
    ...recipeFields(r),
    versions: versions.filter((v) => v.recipe_id === r.id).map(({ recipe_id: _, ...v }) => v),
  }));
}

export async function getRecipe(viewer: Viewer, recipeId: string, trx: Db = db): Promise<Recipe> {
  const recipe = await homeRecipe(trx, viewer, recipeId);
  const ids = (
    await trx
      .selectFrom('recipe_versions')
      .select('id')
      .where('recipe_id', '=', recipeId)
      .orderBy('is_original', 'desc')
      .orderBy('created_at')
      .execute()
  ).map((v) => v.id);
  const versions = await loadVersions(trx, ids);
  const photos = await trx
    .selectFrom('recipe_photos')
    .select(['id', 'step_id', 'caption'])
    .where('recipe_id', '=', recipeId)
    .orderBy('position')
    .execute();
  return { ...recipeFields(recipe), photos, versions: ids.map((id) => versions.get(id)!) };
}

function requireStorage() {
  const storage = photoStorage();
  if (!storage) throw new InvalidError('Photo storage is not configured.');
  return storage;
}

export async function addPhoto(viewer: Viewer, recipeId: string, input: PhotoInput) {
  await myRecipe(db, viewer, recipeId);
  const storage = requireStorage();
  const stepId = input.step_id ?? null;
  if (stepId) {
    const step = await db
      .selectFrom('recipe_steps as s')
      .innerJoin('recipe_versions as v', 'v.id', 's.version_id')
      .select('s.id')
      .where('s.id', '=', stepId)
      .where('v.recipe_id', '=', recipeId)
      .executeTakeFirst();
    if (!step) throw new InvalidError('Use a step id from this recipe.');
  }
  const bytes = await encodePhoto(input.image_base64);
  if (!bytes) throw new InvalidError('Use a JPEG, PNG or WebP photo of at most 50 megapixels.');
  const key = `recipes/${recipeId}/${randomUUID()}.webp`;
  // If the upload or the following transaction is interrupted, the object is still collected.
  await db
    .insertInto('photo_cleanup')
    .values({ object_key: key, delete_after: new Date(Date.now() + 3_600_000) })
    .execute();
  await storage.put(key, bytes);
  return db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom('photo_cleanup')
      .where('object_key', '=', key)
      .returning('object_key')
      .executeTakeFirstOrThrow();
    await trx.updateTable('recipes').set({ updated_at: new Date() }).where('id', '=', recipeId).execute();
    return trx
      .insertInto('recipe_photos')
      .values({ recipe_id: recipeId, step_id: stepId, caption: input.caption ?? null, object_key: key })
      .returning(['id', 'step_id', 'caption'])
      .executeTakeFirstOrThrow();
  });
}

export async function deletePhoto(viewer: Viewer, recipeId: string, photoId: string) {
  await myRecipe(db, viewer, recipeId);
  await db.transaction().execute(async (trx) => {
    const removed = await trx
      .deleteFrom('recipe_photos')
      .where('recipe_id', '=', recipeId)
      .where('id', '=', photoId)
      .returning('id')
      .executeTakeFirst();
    if (!removed) throw new NotFoundError('Photo');
    await trx.updateTable('recipes').set({ updated_at: new Date() }).where('id', '=', recipeId).execute();
  });
}

/** Only issue temporary links when the viewer opens the gallery. */
export async function photoLinks(viewer: Viewer, recipeId: string) {
  await homeRecipe(db, viewer, recipeId);
  const storage = requireStorage();
  const photos = await db
    .selectFrom('recipe_photos')
    .select(['id', 'object_key'])
    .where('recipe_id', '=', recipeId)
    .execute();
  return Promise.all(photos.map(async (p) => ({ id: p.id, url: await storage.sign(p.object_key) })));
}

export async function getVersion(viewer: Viewer, versionId: string): Promise<RecipeVersion> {
  await homeVersion(db, viewer, versionId);
  return (await loadVersions(db, [versionId])).get(versionId)!;
}

export async function createRecipe(viewer: Viewer, input: RecipeCreate): Promise<Recipe> {
  return db.transaction().execute(async (trx) => {
    const { id } = await trx
      .insertInto('recipes')
      .values({
        user_id: viewer.id,
        title: input.title,
        description: input.description ?? null,
        source_url: input.source_url ?? null,
        source_name: input.source_name ?? null,
        kind: input.kind ?? 'full',
        tags: input.tags ?? [],
        image_url: input.image_url ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await insertVersion(trx, viewer.id, id, { ...input.original, label: input.original.label ?? 'Original' }, true);
    return getRecipe(viewer, id, trx);
  });
}

export async function updateRecipe(
  viewer: Viewer,
  recipeId: string,
  input: z.infer<typeof RecipeUpdate>,
): Promise<Recipe> {
  await myRecipe(db, viewer, recipeId);
  await db
    .updateTable('recipes')
    .set({
      ...(input.title !== undefined && { title: input.title }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.source_url !== undefined && { source_url: input.source_url }),
      ...(input.source_name !== undefined && { source_name: input.source_name }),
      ...(input.kind !== undefined && { kind: input.kind }),
      ...(input.tags !== undefined && { tags: input.tags }),
      ...(input.image_url !== undefined && { image_url: input.image_url }),
      updated_at: new Date(),
    })
    .where('id', '=', recipeId)
    .execute();
  return getRecipe(viewer, recipeId);
}

export async function archiveRecipe(viewer: Viewer, recipeId: string): Promise<void> {
  await myRecipe(db, viewer, recipeId);
  await db.updateTable('recipes').set({ archived_at: new Date() }).where('id', '=', recipeId).execute();
}

/**
 * Deletes a recipe and its versions. Refused while a service uses one of them, since deleting would
 * cascade to it. That includes the past plans of a home the owner has left, which they can't see.
 */
export async function deleteRecipe(viewer: Viewer, recipeId: string): Promise<void> {
  await myRecipe(db, viewer, recipeId);
  const homes = await db
    .selectFrom('services')
    .innerJoin('recipe_versions as v', 'v.id', 'services.version_id')
    .select('services.household_id')
    .distinct()
    .where('v.recipe_id', '=', recipeId)
    .execute();
  if (homes.some((h) => h.household_id === viewer.householdId))
    throw new InvalidError('A planned service uses this recipe. Remove the service first, or archive the recipe.');
  if (homes.length) throw new InvalidError("A past plan in a home you've left uses this recipe. Archive it instead.");
  await db.deleteFrom('recipes').where('id', '=', recipeId).execute();
}

export async function createVersion(viewer: Viewer, recipeId: string, input: VersionInput): Promise<RecipeVersion> {
  return db.transaction().execute(async (trx) => {
    await myRecipe(trx, viewer, recipeId);
    const id = await insertVersion(trx, viewer.id, recipeId, input, false);
    return (await loadVersions(trx, [id])).get(id)!;
  });
}

/**
 * Replaces whichever parts are given. Ingredients and steps are replaced as whole lists.
 * Step links point at ingredient lines, so replacing ingredients without steps drops the links.
 */
export async function updateVersion(viewer: Viewer, versionId: string, input: VersionUpdate): Promise<RecipeVersion> {
  return db.transaction().execute(async (trx) => {
    const { recipe_id } = await myVersion(trx, viewer, versionId);
    await trx
      .selectFrom('recipe_versions')
      .select('id')
      .where('id', '=', versionId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const fields = {
      ...(input.label !== undefined && { label: input.label }),
      ...(input.servings !== undefined && { servings: input.servings }),
      ...(input.notes !== undefined && { notes: input.notes }),
      ...(input.prep_minutes !== undefined && { prep_minutes: input.prep_minutes }),
      ...(input.cook_minutes !== undefined && { cook_minutes: input.cook_minutes }),
    };
    if (Object.keys(fields).length) {
      await trx.updateTable('recipe_versions').set(fields).where('id', '=', versionId).execute();
    }
    await writeVersionContents(trx, viewer.id, versionId, input);
    await trx.updateTable('recipes').set({ updated_at: new Date() }).where('id', '=', recipe_id).execute();
    return (await loadVersions(trx, [versionId])).get(versionId)!;
  });
}

export async function deleteVersion(viewer: Viewer, versionId: string): Promise<void> {
  const { recipe_id } = await myVersion(db, viewer, versionId);
  const used = await db.selectFrom('services').select('id').where('version_id', '=', versionId).executeTakeFirst();
  if (used) throw new InvalidError('This version is used by a planned service. Remove the service first.');
  const count = await db
    .selectFrom('recipe_versions')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('recipe_id', '=', recipe_id)
    .executeTakeFirstOrThrow();
  if (Number(count.n) <= 1) throw new InvalidError('A recipe needs at least one version');
  await db.deleteFrom('recipe_versions').where('id', '=', versionId).execute();
}

/* ------------------------------ Services & portions ------------------------- */

async function resolvePortionTargets(viewer: Viewer, portions: PortionInput[]) {
  const people = await listPeople(viewer);
  return portions.map((p) => {
    const person = p.person_id ? people.find((x) => x.id === p.person_id) : undefined;
    if (p.person_id && !person) throw new NotFoundError('Person');
    const target = p.target_kcal ?? (person && p.slot ? slotTarget(person, p.slot).kcal : null);
    if (!target) throw new InvalidError('Each portion needs target_kcal, or a person and slot');
    return {
      person_id: p.person_id ?? null,
      date: p.date ?? null,
      slot: p.slot ?? null,
      target_kcal: target,
    };
  });
}

async function homeService(trx: Db, viewer: Viewer, serviceId: string) {
  const service = await trx
    .selectFrom('services')
    .selectAll()
    .where('id', '=', serviceId)
    .where('household_id', '=', viewer.householdId)
    .executeTakeFirst();
  if (!service) throw new NotFoundError('Service');
  return service;
}

/** Plans a version from anyone's recipe in the home. The service belongs to the home. */
export async function planService(viewer: Viewer, input: ServiceCreate): Promise<Service> {
  await homeVersion(db, viewer, input.version_id);
  const portions = await resolvePortionTargets(viewer, input.portions);
  const id = await db.transaction().execute(async (trx) => {
    const { id } = await trx
      .insertInto('services')
      .values({
        household_id: viewer.householdId,
        version_id: input.version_id,
        cook_date: input.cook_date,
        notes: input.notes ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('portions')
      .values(portions.map((p) => ({ ...p, service_id: id })))
      .execute();
    return id;
  });
  return getService(viewer, id);
}

/** Plans several services atomically, e.g. a week of breakfasts. */
export async function planServices(viewer: Viewer, inputs: ServiceCreate[]): Promise<Service[]> {
  const prepared: { input: ServiceCreate; portions: Awaited<ReturnType<typeof resolvePortionTargets>> }[] = [];
  for (const input of inputs) {
    await homeVersion(db, viewer, input.version_id);
    prepared.push({ input, portions: await resolvePortionTargets(viewer, input.portions) });
  }
  const ids = await db.transaction().execute(async (trx) => {
    const out: string[] = [];
    for (const { input, portions } of prepared) {
      const { id } = await trx
        .insertInto('services')
        .values({
          household_id: viewer.householdId,
          version_id: input.version_id,
          cook_date: input.cook_date,
          notes: input.notes ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('portions')
        .values(portions.map((p) => ({ ...p, service_id: id })))
        .execute();
      out.push(id);
    }
    return out;
  });
  return Promise.all(ids.map((id) => getService(viewer, id)));
}

export async function addPortions(viewer: Viewer, serviceId: string, portions: PortionInput[]): Promise<Service> {
  await homeService(db, viewer, serviceId);
  const rows = await resolvePortionTargets(viewer, portions);
  await db
    .insertInto('portions')
    .values(rows.map((p) => ({ ...p, service_id: serviceId })))
    .execute();
  return getService(viewer, serviceId);
}

export async function getService(viewer: Viewer, serviceId: string): Promise<Service> {
  const s = await db
    .selectFrom('services as s')
    .innerJoin('recipe_versions as v', 'v.id', 's.version_id')
    .innerJoin('recipes as r', 'r.id', 'v.recipe_id')
    .selectAll('s')
    .select([
      'r.id as recipe_id',
      'r.title as recipe_title',
      'v.label as version_label',
      'v.servings as version_servings',
    ])
    .where('s.id', '=', serviceId)
    .where('s.household_id', '=', viewer.householdId)
    .executeTakeFirst();
  if (!s) throw new NotFoundError('Service');
  const [portionRows, nutrition] = await Promise.all([
    db
      .selectFrom('portions as p')
      .leftJoin('people as pe', 'pe.id', 'p.person_id')
      .selectAll('p')
      .select('pe.name as person_name')
      .where('p.service_id', '=', serviceId)
      .orderBy('p.date')
      .orderBy('p.created_at')
      .execute(),
    versionNutrition([s.version_id]),
  ]);
  const shares = sharesFromTargets(portionRows.map((p) => p.target_kcal));
  const batch = nutrition.get(s.version_id) ?? nullTotals();
  const portions: Portion[] = portionRows.map((p, i) => ({
    id: p.id,
    service_id: p.service_id,
    person_id: p.person_id,
    person_name: p.person_name,
    date: p.date,
    slot: p.slot,
    target_kcal: p.target_kcal,
    share: shares[i] ?? 0,
    nutrition: scaleNutrition(batch, shares[i] ?? 0),
  }));
  return {
    id: s.id,
    recipe_id: s.recipe_id,
    recipe_title: s.recipe_title,
    version_id: s.version_id,
    version_label: s.version_label,
    version_servings: s.version_servings,
    cook_date: s.cook_date,
    cooked_weight_g: s.cooked_weight_g,
    notes: s.notes,
    portions,
    dish_up: dishUpGuide(portions, s.cooked_weight_g),
  };
}

export async function updateService(
  viewer: Viewer,
  serviceId: string,
  input: z.infer<typeof ServiceUpdate>,
): Promise<Service> {
  await homeService(db, viewer, serviceId);
  const fields = {
    ...(input.cooked_weight_g !== undefined && { cooked_weight_g: input.cooked_weight_g }),
    ...(input.cook_date !== undefined && { cook_date: input.cook_date }),
    ...(input.notes !== undefined && { notes: input.notes }),
  };
  if (Object.keys(fields).length) await db.updateTable('services').set(fields).where('id', '=', serviceId).execute();
  return getService(viewer, serviceId);
}

export async function deleteService(viewer: Viewer, serviceId: string): Promise<void> {
  await homeService(db, viewer, serviceId);
  await db.deleteFrom('services').where('id', '=', serviceId).execute();
}

async function homePortion(viewer: Viewer, portionId: string) {
  const p = await db
    .selectFrom('portions as p')
    .innerJoin('services as s', 's.id', 'p.service_id')
    .select(['p.id', 'p.service_id'])
    .where('p.id', '=', portionId)
    .where('s.household_id', '=', viewer.householdId)
    .executeTakeFirst();
  if (!p) throw new NotFoundError('Portion');
  return p;
}

export async function updatePortion(
  viewer: Viewer,
  portionId: string,
  input: z.infer<typeof PortionUpdate>,
): Promise<Service> {
  const { service_id } = await homePortion(viewer, portionId);
  if (input.person_id && !(await listPeople(viewer)).some((p) => p.id === input.person_id)) {
    throw new NotFoundError('Person');
  }
  const fields = {
    ...(input.person_id !== undefined && { person_id: input.person_id }),
    ...(input.date !== undefined && { date: input.date }),
    ...(input.slot !== undefined && { slot: input.slot }),
    ...(input.target_kcal !== undefined && { target_kcal: input.target_kcal }),
  };
  if (Object.keys(fields).length) await db.updateTable('portions').set(fields).where('id', '=', portionId).execute();
  return getService(viewer, service_id);
}

/** Removes a portion. Removing the last portion removes the service. */
export async function removePortion(viewer: Viewer, portionId: string): Promise<Service | null> {
  const { service_id } = await homePortion(viewer, portionId);
  await db.deleteFrom('portions').where('id', '=', portionId).execute();
  const left = await db.selectFrom('portions').select('id').where('service_id', '=', service_id).executeTakeFirst();
  if (!left) {
    await db.deleteFrom('services').where('id', '=', service_id).execute();
    return null;
  }
  return getService(viewer, service_id);
}

/* ----------------------------------- Plan ----------------------------------- */

function nullTotals(): NutritionTotals {
  return Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, null])) as NutritionTotals;
}

async function versionNutrition(versionIds: string[]): Promise<Map<string, NutritionTotals>> {
  if (!versionIds.length) return new Map();
  const rows = await db.selectFrom('nutrition').selectAll().where('version_id', 'in', versionIds).execute();
  return new Map(
    rows.map((n) => [n.version_id, Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, n[k]])) as NutritionTotals]),
  );
}

function datesBetween(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  if (d > last) throw new InvalidError('start must be on or before end');
  while (d <= last && out.length < 62) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export async function getPlan(viewer: Viewer, start: string, end: string): Promise<Plan> {
  const dates = datesBetween(start, end);
  const members = await listPeople(viewer);

  // Every service with a portion in range or cooked in range, with all of its portions (shares need the whole service).
  const serviceIds = (
    await db
      .selectFrom('services as s')
      .leftJoin('portions as p', 'p.service_id', 's.id')
      .select('s.id')
      .distinct()
      .where('s.household_id', '=', viewer.householdId)
      .where((eb) =>
        eb.or([
          eb.and([eb('p.date', '>=', start), eb('p.date', '<=', end)]),
          eb.and([eb('s.cook_date', '>=', start), eb('s.cook_date', '<=', end)]),
        ]),
      )
      .execute()
  ).map((r) => r.id);
  const services = await Promise.all(serviceIds.map((id) => getService(viewer, id)));

  // Someone who has left the home keeps their past meals in its plan, so they're listed too.
  const named = new Set(services.flatMap((s) => s.portions.flatMap((p) => (p.person_id ? [p.person_id] : []))));
  const gone = [...named].filter((id) => !members.some((p) => p.id === id));
  const former = gone.length
    ? (await db.selectFrom('people').selectAll().where('id', 'in', gone).orderBy('created_at').execute()).map(toPerson)
    : [];

  const days: PlanDay[] = dates.map((date) => ({
    date,
    people: [...members, ...former].map((person) => ({
      person_id: person.id,
      name: person.name,
      target_kcal: person.daily_kcal ?? DEFAULT_DAILY_KCAL,
      default_kcal: person.daily_kcal == null,
      target_protein_g: person.daily_protein_g,
      totals: emptyTotals(),
      meals: [],
    })),
  }));

  const unassigned: Portion[] = [];
  for (const service of services) {
    for (const portion of service.portions) {
      const day = days.find((d) => d.date === portion.date);
      const entry = day?.people.find((p) => p.person_id === portion.person_id);
      if (!portion.date || !portion.person_id || !portion.slot) {
        // A dated leftover belongs to its own date's range; an undated one to the cook date's.
        const when = portion.date ?? service.cook_date;
        if (when >= start && when <= end) unassigned.push(portion);
        continue;
      }
      if (!entry) continue;
      entry.meals.push({
        portion_id: portion.id,
        service_id: service.id,
        recipe_id: service.recipe_id,
        recipe_title: service.recipe_title,
        version_label: service.version_label,
        slot: portion.slot,
        share: portion.share,
        nutrition: portion.nutrition,
      });
      entry.totals = addNutrition(entry.totals, portion.nutrition);
    }
  }
  for (const day of days) {
    for (const p of day.people) p.meals.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
    // Former members only on the days they ate.
    day.people = day.people.filter((p) => p.meals.length || members.some((m) => m.id === p.person_id));
  }
  return { start, end, days, unassigned };
}

/* --------------------------------- Shopping --------------------------------- */

/** The home's shopping list. Lines from different members' catalogues combine by name. */
export async function shoppingList(
  viewer: Viewer,
  opts: { start: string; end: string } | { version_ids: string[] },
): Promise<ShoppingList> {
  let versionIds: string[];
  if ('version_ids' in opts) {
    for (const id of new Set(opts.version_ids)) await homeVersion(db, viewer, id);
    versionIds = opts.version_ids;
  } else {
    versionIds = (
      await db
        .selectFrom('services')
        .select('version_id')
        .where('household_id', '=', viewer.householdId)
        .where('cook_date', '>=', opts.start)
        .where('cook_date', '<=', opts.end)
        .orderBy('cook_date')
        .execute()
    ).map((s) => s.version_id);
  }
  const versions = await loadVersions(db, [...new Set(versionIds)]);
  const titles = new Map(
    (
      await db
        .selectFrom('recipes as r')
        .innerJoin('recipe_versions as v', 'v.recipe_id', 'r.id')
        .select(['v.id', 'r.title'])
        .where('v.id', 'in', versionIds.length ? [...new Set(versionIds)] : ['00000000-0000-0000-0000-000000000000'])
        .execute()
    ).map((r) => [r.id, r.title]),
  );
  const lines = versionIds.flatMap((id) =>
    (versions.get(id)?.ingredients ?? []).map((i) => ({
      ingredient_id: i.ingredient_id,
      ingredient: i.ingredient,
      aisle: i.aisle,
      quantity: i.quantity,
      unit: i.unit,
      raw_text: i.raw_text,
      optional: i.optional,
      recipe_title: titles.get(id) ?? '',
    })),
  );
  return {
    home_id: viewer.householdId,
    start: 'start' in opts ? opts.start : null,
    end: 'end' in opts ? opts.end : null,
    items: aggregateShopping(lines),
  };
}

/* ---------------------------------- Homes ---------------------------------- */

class AccountExists extends Error {}

/**
 * Makes an account in a home of its own, with its profile, which has no targets yet. Returns null
 * when the Clerk user already has an account (two first requests at once).
 */
export async function createAccount(name: string, clerkUserId: string | null = null) {
  try {
    return await db.transaction().execute(async (trx) => {
      const home = await trx.insertInto('households').defaultValues().returning('id').executeTakeFirstOrThrow();
      const user = await trx
        .insertInto('users')
        .values({ name, clerk_user_id: clerkUserId, household_id: home.id })
        .onConflict((oc) => oc.column('clerk_user_id').doNothing())
        .returning(['id', 'name', 'household_id'])
        .executeTakeFirst();
      if (!user) throw new AccountExists();
      await trx
        .insertInto('people')
        .values({ user_id: user.id, name, slot_split: JSON.stringify(DEFAULT_SLOT_SPLIT) })
        .execute();
      return user;
    });
  } catch (error) {
    if (error instanceof AccountExists) return null;
    throw error;
  }
}

export async function getHome(viewer: Viewer, trx: Db = db): Promise<Home> {
  const members = await trx
    .selectFrom('users as u')
    .innerJoin('people as p', (join) => join.onRef('p.user_id', '=', 'u.id').on('p.archived_at', 'is', null))
    .innerJoin('households as h', 'h.id', 'u.household_id')
    .select(['u.id', 'p.name', 'p.id as person_id'])
    // The original member started the home. Anyone who joined (or rejoined) used an invite.
    .select(
      sql<Date>`coalesce((select max(used_at) from invites
      where household_id = h.id and used_by = u.id), h.created_at)`.as('joined_at'),
    )
    .where('u.household_id', '=', viewer.householdId)
    .orderBy('u.created_at')
    .execute();
  return { id: viewer.householdId, members: members.map((m) => ({ ...m, joined_at: m.joined_at.toISOString() })) };
}

// No 0/O or 1/I/L, so a code read aloud or typed from a message comes out right.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const INVITE_DAYS = 7;

/** A code that lets one person join the viewer's home, once, within a week. */
export async function createInvite(viewer: Viewer): Promise<HomeInvite> {
  const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  const expires = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
  await db
    .insertInto('invites')
    .values({ code, household_id: viewer.householdId, created_by: viewer.id, expires_at: expires })
    .execute();
  return { code, expires_at: expires.toISOString() };
}

/** Check again under a row lock when redeeming. Preview never reserves or spends a code. */
async function checkInvite(viewer: Viewer, code: string, trx?: Transaction<DB>) {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const query = (trx ?? db).selectFrom('invites').selectAll().where('code', '=', clean);
  const invite = await (trx ? query.forUpdate() : query).executeTakeFirst();
  if (!invite || invite.used_at || invite.expires_at < new Date()) {
    throw new InvalidError("That invite code doesn't work. It may have expired or been used. Ask for a new one.");
  }
  if (invite.household_id === viewer.householdId) throw new InvalidError("You're already in this home.");
  const { members } = await getHome({ ...viewer, householdId: invite.household_id }, trx);
  const host = members.find((m) => m.id === invite.created_by) ?? members[0];
  if (!host) throw new InvalidError('Nobody lives in that home any more. Ask for a new invite.');
  return { invite, host: host.name };
}

/** Only the host's display name crosses homes. Both counts describe the caller's current data. */
export async function previewHome(viewer: Viewer, code: string | null): Promise<HomePreview> {
  const host = code === null ? null : (await checkInvite(viewer, code)).host;
  const { recipes, services } = await accountDataCounts(viewer.id);
  return { current_home_id: viewer.householdId, host, recipes, services };
}

/**
 * Moves the viewer into the home an invite is for. Their recipes and profile come with them, and
 * they start on that home's plan; the home they leave keeps its own (see moveHome).
 */
export async function joinHome(viewer: Viewer, code: string): Promise<Home> {
  return db.transaction().execute(async (trx) => {
    const { invite } = await checkInvite(viewer, code, trx);
    await trx
      .updateTable('invites')
      .set({ used_by: viewer.id, used_at: new Date() })
      .where('code', '=', invite.code)
      .execute();
    await moveHome(trx, viewer, invite.household_id);
    return getHome({ id: viewer.id, householdId: invite.household_id }, trx);
  });
}

/** Moves the viewer out of a shared home into a new home of their own. */
export async function leaveHome(viewer: Viewer): Promise<Home> {
  return db.transaction().execute(async (trx) => {
    const others = await trx
      .selectFrom('users')
      .select('id')
      .where('household_id', '=', viewer.householdId)
      .where('id', '!=', viewer.id)
      .executeTakeFirst();
    if (!others) throw new InvalidError("You're the only one in this home.");
    const home = await trx.insertInto('households').defaultValues().returning('id').executeTakeFirstOrThrow();
    await moveHome(trx, viewer, home.id);
    return getHome({ id: viewer.id, householdId: home.id }, trx);
  });
}

/**
 * Moves an account to another home. The home it leaves keeps its past, including meals from the
 * account's recipes and its own past portions. If others still live there, it loses the account's
 * meals from today on, and dishes cooked after today from the account's recipes, which it could no
 * longer see. A home nobody is left in keeps its whole plan, unseen.
 *
 * Shares are worked out from all of a service's portions, so removing one changes what the others
 * got. For a dish cooked today or earlier, the account's portions from today become unassigned
 * leftovers instead, so what people already ate stays as it was.
 */
async function moveHome(trx: Transaction<DB>, viewer: Viewer, householdId: string) {
  const old = viewer.householdId;
  const others = await trx
    .selectFrom('users')
    .select('id')
    .where('household_id', '=', old)
    .where('id', '!=', viewer.id)
    .executeTakeFirst();
  if (others) {
    await sql`
      DELETE FROM services s USING recipe_versions v, recipes r
      WHERE s.version_id = v.id AND v.recipe_id = r.id
        AND s.household_id = ${old} AND r.user_id = ${viewer.id} AND s.cook_date > current_date`.execute(trx);
    const theirs = sql`
      p.service_id = s.id AND s.household_id = ${old}
        AND p.person_id IN (SELECT id FROM people WHERE user_id = ${viewer.id})
        AND coalesce(p.date, s.cook_date) >= current_date`;
    await sql`DELETE FROM portions p USING services s WHERE ${theirs} AND s.cook_date > current_date`.execute(trx);
    await sql`
      UPDATE portions p SET person_id = NULL FROM services s
      WHERE ${theirs} AND s.cook_date <= current_date`.execute(trx);
    // A service with no portions left has nobody to cook for.
    await sql`
      DELETE FROM services s
      WHERE s.household_id = ${old} AND NOT EXISTS (SELECT 1 FROM portions p WHERE p.service_id = s.id)`.execute(trx);
  }
  await trx.updateTable('users').set({ household_id: householdId }).where('id', '=', viewer.id).execute();
}

/* ------------------------------ Account data ------------------------------ */

export interface AccountDataCounts {
  /** Every person the account has had: its profile, and people archived when homes arrived. */
  people: number;
  recipes: number;
  ingredients: number;
  /** The plan of the account's home, which any other members share. */
  services: number;
}

/** How much an account holds. The account scripts use it to describe and guard what they change. */
export async function accountDataCounts(userId: string): Promise<AccountDataCounts> {
  const { rows } = await sql<AccountDataCounts>`
    SELECT
      (SELECT count(*) FROM people WHERE user_id = ${userId})::int AS people,
      (SELECT count(*) FROM recipes WHERE user_id = ${userId})::int AS recipes,
      (SELECT count(*) FROM ingredients WHERE user_id = ${userId})::int AS ingredients,
      (SELECT count(*) FROM services
        WHERE household_id = (SELECT household_id FROM users WHERE id = ${userId}))::int AS services
  `.execute(db);
  return rows[0]!;
}

/**
 * Deletes what an account holds: its recipes (with their versions, and any meal cooked from them),
 * its ingredients and archived people. In a home of its own, the plan goes too. In a shared home, it
 * moves to an empty home of its own first, leaving the others their plan. The account and its profile
 * stay, so its Apple or Google sign-in and its agent tokens keep working.
 */
export async function clearAccountData(userId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const { household_id } = await trx
      .selectFrom('users')
      .select('household_id')
      .where('id', '=', userId)
      .executeTakeFirstOrThrow();
    const shared = await trx
      .selectFrom('users')
      .select('id')
      .where('household_id', '=', household_id)
      .where('id', '!=', userId)
      .executeTakeFirst();
    if (shared) {
      const home = await trx.insertInto('households').defaultValues().returning('id').executeTakeFirstOrThrow();
      await moveHome(trx, { id: userId, householdId: household_id }, home.id);
    } else {
      await trx.deleteFrom('services').where('household_id', '=', household_id).execute();
    }
    await trx.deleteFrom('recipes').where('user_id', '=', userId).execute();
    await trx.deleteFrom('ingredients').where('user_id', '=', userId).execute();
    await trx.deleteFrom('people').where('user_id', '=', userId).where('archived_at', 'is not', null).execute();
  });
}
