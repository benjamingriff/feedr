import { z } from 'zod';

export const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export const Slot = z.enum(SLOTS);
export type Slot = z.infer<typeof Slot>;

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const Id = z.uuid();

/** Fraction of a person's daily calories for each meal slot. Snack is the total for all snacks that day. */
export const SlotSplit = z.object({
  breakfast: z.number().min(0).max(1),
  lunch: z.number().min(0).max(1),
  dinner: z.number().min(0).max(1),
  snack: z.number().min(0).max(1),
});
export type SlotSplit = z.infer<typeof SlotSplit>;
export const DEFAULT_SLOT_SPLIT: SlotSplit = { breakfast: 0.25, lunch: 0.3, dinner: 0.35, snack: 0.1 };

/** A profile: someone in the home, with targets they can leave empty. */
export const PersonInput = z.object({
  name: z.string().min(1),
  weight_kg: z.number().positive().nullish(),
  daily_kcal: z
    .number()
    .int()
    .positive()
    .nullish()
    .describe('Daily calorie target. null clears it, and the default of 2000 kcal is used for portions.'),
  daily_protein_g: z.number().nonnegative().nullish(),
  slot_split: SlotSplit.optional(),
});
export const PersonUpdate = PersonInput.partial();

/** Nutrition for the WHOLE batch a version makes, not per serving. */
export const NutritionInput = z.object({
  kcal: z.number().nonnegative(),
  protein_g: z.number().nonnegative(),
  carbs_g: z.number().nonnegative(),
  fat_g: z.number().nonnegative(),
  saturated_fat_g: z.number().nonnegative().nullish(),
  fibre_g: z.number().nonnegative().nullish(),
  sugar_g: z.number().nonnegative().nullish(),
  salt_g: z.number().nonnegative().nullish(),
  extra: z.record(z.string(), z.number()).optional().describe('Further nutrients, e.g. {"iron_mg": 4.2}'),
  source: z
    .enum(['from_source', 'agent_estimate'])
    .describe(
      "agent_estimate: your own estimate. from_source: only when its ingredients are exactly the source's and every figure is published.",
    ),
  notes: z.string().nullish().describe('Leave empty'),
});
export type NutritionInput = z.infer<typeof NutritionInput>;

/** An agent's estimate for one ingredient line. The server adds a version's lines up for its batch nutrition. */
export const LineNutritionInput = z.object({
  kcal: z.number().nonnegative(),
  protein_g: z.number().nonnegative(),
  carbs_g: z.number().nonnegative(),
  fat_g: z.number().nonnegative(),
});

export const IngredientLineInput = z.object({
  ingredient: z
    .string()
    .min(1)
    .describe(
      'The plain name the app shows, in the singular, e.g. "red onion", "egg", "bay leaf", with qualifiers like "skinless" in preparation. Reuse names from list_ingredients.',
    ),
  aisle: z
    .string()
    .nullish()
    .describe(
      'For a new ingredient: an existing aisle, or one of Produce, Meat & fish, Dairy, Bakery, Baking, Spices, Tins & jars, Rice & pasta, Oils & sauces, Frozen. Omit for water.',
    ),
  quantity: z
    .number()
    .positive()
    .nullish()
    .describe('Give one whenever the line has a number. Leave it out only for unmeasured lines like salt to taste.'),
  unit: z
    .string()
    .nullish()
    .describe(
      'Whole vegetables and eggs by count (omit unit: 1 onion), tsp or tbsp for spices, oil and small amounts, g or ml for the rest, or a count word like "clove". A tin goes by its weight (400 g tinned tomatoes, not 1 can). Omit for whole items (2 eggs), never "count". Pieces measured by length, like ginger, go in g.',
    ),
  raw_text: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only for a line with no quantity: the amount as the cook reads it, e.g. "To taste", "A pinch". With a quantity, leave it out and the server writes it.',
    ),
  preparation: z
    .string()
    .nullish()
    .describe(
      'Prep done before cooking starts, e.g. "finely sliced". Shown under the name. Prep done partway through (after charring) goes in that step.',
    ),
  section: z
    .string()
    .nullish()
    .describe('Only when the recipe has separate parts, e.g. "Sauce". Then every line gets one.'),
  optional: z.boolean().optional().describe('For garnishes and extras'),
  nutrition: LineNutritionInput.optional().describe(
    "Your estimate for this line's amount as measured (raw meat, dry rice and pasta), with the same per-gram figures in every version (for a coating or marinade, count what's eaten, about two-thirds): oil about 8 kcal per ml, dry rice or pasta about 3.5 kcal per g, raw beef or chicken about 1.2 to 2.5 kcal per g. 0 for water and salt.",
  ),
});
export type IngredientLineInput = z.infer<typeof IngredientLineInput>;

export const StepIngredientInput = z.object({
  line: z.number().int().nonnegative().describe("Index into this version's ingredients array, starting at 0"),
  quantity: z
    .number()
    .positive()
    .nullish()
    .describe('Amount used in this step, when the step uses only part of the line'),
  unit: z.string().nullish(),
});

export const StepInput = z.object({
  text: z
    .string()
    .min(1)
    .describe('One stage of cooking in one to three short sentences, naming each linked ingredient as on its line'),
  section: z.string().nullish(),
  timer_seconds: z
    .number()
    .int()
    .positive()
    .nullish()
    .describe(
      "For one wait the cook times, until their next action; the step's text gives that one time. For a range, the shortest. None for hands-on work or packet times.",
    ),
  ingredients: z
    .array(StepIngredientInput)
    .optional()
    .describe('The ingredient lines this step uses. The app lists them beside the step in cook mode.'),
});

export const VersionInput = z.object({
  label: z.string().min(1).describe('What makes this version different, e.g. "Original", "Chicken", "High protein"'),
  servings: z.number().positive().describe('How many even portions the batch makes'),
  notes: z
    .string()
    .nullish()
    .describe(
      'Usually empty. One short line the cook must know before starting, e.g. "High protein: twice the usual chicken". Never what changed or why (not "Chicken replaces the beef").',
    ),
  based_on_version_id: Id.nullish().describe(
    "The version this one starts from: a versions[].id from get_recipe, not the recipe's id",
  ),
  prep_minutes: z.number().int().nonnegative().nullish().describe('Hands-on prep time. Set it and cook_minutes.'),
  cook_minutes: z
    .number()
    .int()
    .nonnegative()
    .nullish()
    .describe('Cooking time, worked out from the final steps with parallel work counted once'),
  ingredients: z.array(IngredientLineInput),
  steps: z.array(StepInput),
  nutrition: NutritionInput.optional().describe(
    "Leave out: the server adds up the lines' estimates. Send it only to copy a source's published figures for its unchanged recipe, as the whole batch (per-serving figures times its yield).",
  ),
});
export type VersionInput = z.infer<typeof VersionInput>;

// Only edits can reuse a step id. A copied version gets new steps and no inherited step photos.
export const VersionUpdate = VersionInput.partial().extend({
  steps: z
    .array(
      StepInput.extend({
        id: Id.optional().describe(
          'For edits, keep the step id from get_recipe, even when reordering. Omit for new steps.',
        ),
      }),
    )
    .optional(),
});
export type VersionUpdate = z.infer<typeof VersionUpdate>;

export const PhotoInput = z.object({
  step_id: Id.nullish().describe('Use a step id from get_recipe, or omit for the finished dish.'),
  caption: z.string().trim().min(1).max(240).nullish(),
  image_base64: z
    .string()
    .min(1)
    .max(8 * 1024 * 1024)
    .describe('Base64 JPEG, PNG or WebP, up to 6 MiB before encoding.'),
});
export type PhotoInput = z.infer<typeof PhotoInput>;

export const RecipeFields = z.object({
  title: z.string().min(1),
  description: z.string().nullish().describe('One or two sentences on what the dish is and what it is like to eat'),
  source_url: z.url().nullish(),
  source_name: z.string().nullish(),
  kind: z.enum(['full', 'simple']).optional().describe('"simple" for snacks like "yoghurt + honey"'),
  tags: z.array(z.string()).optional().describe('Meal type: breakfast, lunch, dinner or treat'),
  image_url: z.url().nullish().describe('Legacy source URL only. Use add_recipe_photo for the gallery.'),
});

export const RecipeCreate = RecipeFields.extend({
  original: VersionInput.partial({ label: true }).describe(
    'The recipe as this household cooks it. Its label defaults to "Original".',
  ),
});
export type RecipeCreate = z.infer<typeof RecipeCreate>;
export const RecipeUpdate = RecipeFields.partial();

export const PortionInput = z
  .object({
    person_id: Id.nullish(),
    date: IsoDate.nullish(),
    slot: Slot.nullish(),
    target_kcal: z
      .number()
      .positive()
      .nullish()
      .describe(
        'Override the calculated target. Required when there is no person and slot (e.g. unassigned leftovers).',
      ),
  })
  .refine((p) => p.target_kcal != null || (p.person_id != null && p.slot != null), {
    message: 'Give target_kcal, or both person_id and slot so it can be calculated',
  });
export type PortionInput = z.infer<typeof PortionInput>;

export const ServiceCreate = z.object({
  version_id: Id,
  cook_date: IsoDate,
  notes: z.string().nullish(),
  portions: z.array(PortionInput).min(1),
});
export type ServiceCreate = z.infer<typeof ServiceCreate>;

export const ServiceUpdate = z.object({
  cooked_weight_g: z.number().positive().nullable().optional(),
  cook_date: IsoDate.optional(),
  notes: z.string().nullable().optional(),
});

export const PortionUpdate = z.object({
  person_id: Id.nullable().optional(),
  date: IsoDate.nullable().optional(),
  slot: Slot.nullable().optional(),
  target_kcal: z.number().positive().optional(),
});

export const DateRange = z.object({ start: IsoDate, end: IsoDate });
