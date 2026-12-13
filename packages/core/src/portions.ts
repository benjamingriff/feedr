import type { Slot, SlotSplit } from './schemas.ts';

/** The daily calories assumed for someone with no target, to split dishes and size meals. */
export const DEFAULT_DAILY_KCAL = 2000;

export interface PersonTargets {
  /** null: no target, so DEFAULT_DAILY_KCAL is used. */
  daily_kcal: number | null;
  daily_protein_g: number | null;
  slot_split: SlotSplit;
}

/** A person's calorie and protein targets for one meal slot. default_kcal is true when they have no calorie target. */
export function slotTarget(
  person: PersonTargets,
  slot: Slot,
): { kcal: number; protein_g: number | null; default_kcal: boolean } {
  const fraction = person.slot_split[slot];
  return {
    kcal: Math.round((person.daily_kcal ?? DEFAULT_DAILY_KCAL) * fraction),
    protein_g: person.daily_protein_g == null ? null : Math.round(person.daily_protein_g * fraction),
    default_kcal: person.daily_kcal == null,
  };
}

/** Each portion's fraction of the cooked dish, proportional to its calorie target. */
export function sharesFromTargets(targets: number[]): number[] {
  const total = targets.reduce((sum, t) => sum + t, 0);
  if (total <= 0) return targets.map(() => (targets.length ? 1 / targets.length : 0));
  return targets.map((t) => t / total);
}
