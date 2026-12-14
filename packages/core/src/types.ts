import type { Slot, SlotSplit } from './schemas.ts';
import type { DishUpGuide } from './dishup.ts';
import type { NutritionTotals } from './nutrition.ts';

/** Response shapes shared by the REST API, the MCP server and the app. */

/** A profile: one per account, so one per member of the home. Only its owner can change it. */
export interface Person {
  id: string;
  /** The account whose profile this is. */
  user_id: string;
  name: string;
  weight_kg: number | null;
  /** null: no target. Portions then use DEFAULT_DAILY_KCAL. */
  daily_kcal: number | null;
  daily_protein_g: number | null;
  slot_split: SlotSplit;
}

export interface Nutrition extends NutritionTotals {
  extra: Record<string, number>;
  source: 'from_source' | 'agent_estimate';
  notes: string | null;
}

export interface IngredientLine {
  id: string;
  ingredient_id: string;
  ingredient: string;
  aisle: string | null;
  quantity: number | null;
  unit: string | null;
  raw_text: string;
  preparation: string | null;
  section: string | null;
  optional: boolean;
}

/** An ingredient line used in a step, with the amount used there when it differs from the whole line. */
export interface StepIngredient {
  line_id: string;
  quantity: number | null;
  unit: string | null;
}

export interface Step {
  id: string;
  position: number;
  text: string;
  section: string | null;
  timer_seconds: number | null;
  ingredients: StepIngredient[];
}

export interface RecipeVersion {
  id: string;
  recipe_id: string;
  label: string;
  servings: number;
  notes: string | null;
  is_original: boolean;
  based_on_version_id: string | null;
  prep_minutes: number | null;
  cook_minutes: number | null;
  /** Whole-batch nutrition. Divide by servings for per serving. */
  nutrition: Nutrition | null;
  ingredients: IngredientLine[];
  steps: Step[];
  created_at: string;
}

/** Who a recipe belongs to: a member of the home, or someone who has left it. */
export interface RecipeOwner {
  id: string;
  name: string;
}

export interface RecipeSummary {
  id: string;
  /** Only the owner can change the recipe or add versions. Everyone in their home can see and plan it. */
  owner: RecipeOwner;
  title: string;
  description: string | null;
  kind: 'full' | 'simple';
  tags: string[];
  image_url: string | null;
  source_url: string | null;
  source_name: string | null;
  /** Original first, then oldest to newest. kcal is for the whole batch. */
  versions: {
    id: string;
    label: string;
    servings: number;
    kcal: number | null;
    is_original: boolean;
    prep_minutes: number | null;
    cook_minutes: number | null;
  }[];
  updated_at: string;
}

export interface RecipePhoto {
  id: string;
  step_id: string | null;
  caption: string | null;
}

export interface Recipe extends Omit<RecipeSummary, 'versions'> {
  photos: RecipePhoto[];
  versions: RecipeVersion[];
}

export interface Portion {
  id: string;
  service_id: string;
  person_id: string | null;
  person_name: string | null;
  date: string | null;
  slot: Slot | null;
  target_kcal: number;
  /** Fraction of the cooked dish, 0..1. */
  share: number;
  /** share × the version's whole-batch nutrition. */
  nutrition: NutritionTotals;
}

export interface Service {
  id: string;
  recipe_id: string;
  recipe_title: string;
  version_id: string;
  version_label: string;
  version_servings: number;
  cook_date: string;
  cooked_weight_g: number | null;
  notes: string | null;
  portions: Portion[];
  dish_up: DishUpGuide;
}

export interface PlanMeal {
  portion_id: string;
  service_id: string;
  recipe_id: string;
  recipe_title: string;
  version_label: string;
  slot: Slot;
  share: number;
  nutrition: NutritionTotals;
}

export interface PlanDayPerson {
  person_id: string;
  name: string;
  /** The daily target, or DEFAULT_DAILY_KCAL when they have none (default_kcal). */
  target_kcal: number;
  default_kcal: boolean;
  target_protein_g: number | null;
  totals: NutritionTotals;
  meals: PlanMeal[];
}

export interface PlanDay {
  date: string;
  people: PlanDayPerson[];
}

export interface Plan {
  start: string;
  end: string;
  days: PlanDay[];
  /** Portions of services in range with no person or date yet, e.g. leftovers. */
  unassigned: Portion[];
}

export interface HomeMember {
  /** The member's account. */
  id: string;
  /** Their profile's name. */
  name: string;
  person_id: string;
  joined_at: string;
}

export interface HomePreview {
  current_home_id: string;
  /** A current member of the destination, or null when leaving for a home of your own. */
  host: string | null;
  recipes: number;
  services: number;
}

/** A home: the accounts that share one meal plan and shopping list. Everyone is in exactly one. */
export interface Home {
  id: string;
  /** Oldest member first. */
  members: HomeMember[];
}

/** A code that lets one person join the home. It works once, until expires_at. */
export interface HomeInvite {
  code: string;
  expires_at: string;
}

export interface Me {
  id: string;
  name: string;
  auth: 'token' | 'clerk';
  home: Home;
}
