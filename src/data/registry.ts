/**
 * Single lookup for every entity definition, plus the derived indices the
 * AI and production systems need. Built once at module load and frozen.
 */
import { INFANTRY } from './infantry';
import { VEHICLES } from './vehicles';
import { AIRCRAFT } from './aircraft';
import { BUILDINGS } from './buildings';
import { DEFENSES } from './defenses';
import { EntityKind, type EntityDef, type BuildingDef } from './types';

export const ALL_DEFS: readonly EntityDef[] = [
  ...INFANTRY,
  ...VEHICLES,
  ...AIRCRAFT,
  ...BUILDINGS,
  ...DEFENSES,
];

const BY_ID = new Map<string, EntityDef>();
for (const def of ALL_DEFS) {
  if (BY_ID.has(def.id)) throw new Error(`Duplicate entity id: ${def.id}`);
  BY_ID.set(def.id, def);
}

export function defOf(id: string): EntityDef {
  const def = BY_ID.get(id);
  if (!def) throw new Error(`Unknown entity id: ${id}`);
  return def;
}

export function tryDefOf(id: string): EntityDef | undefined {
  return BY_ID.get(id);
}

export const DEF_IDS: readonly string[] = ALL_DEFS.map((d) => d.id);

/** Every building that can produce a given unit. Populated from `produces`. */
const PRODUCERS_OF = new Map<string, string[]>();
for (const def of BUILDINGS) {
  for (const unitId of def.produces ?? []) {
    const list = PRODUCERS_OF.get(unitId);
    if (list) list.push(def.id);
    else PRODUCERS_OF.set(unitId, [def.id]);
  }
}

/** The cheapest-to-reach producer, which is the first one declared. */
export function producerOf(unitId: string): string | undefined {
  return PRODUCERS_OF.get(unitId)?.[0];
}

/**
 * All of them, in declaration order.
 *
 * Four units have two possible sources — a supply truck comes from a supply
 * depot or a vehicle factory, a cruise missile from an airfield or a silo. Code
 * that asks only for the first concludes a side cannot build supply trucks
 * while it is standing next to a vehicle factory that could.
 */
export function producersOf(unitId: string): readonly string[] {
  return PRODUCERS_OF.get(unitId) ?? [];
}

export const DEFS_BY_KIND: Readonly<Record<EntityKind, readonly EntityDef[]>> = {
  [EntityKind.Infantry]: INFANTRY,
  [EntityKind.Vehicle]: VEHICLES,
  [EntityKind.Aircraft]: AIRCRAFT,
  [EntityKind.Building]: BUILDINGS,
  [EntityKind.Defense]: DEFENSES,
};

export const HEADQUARTERS_ID = 'commandCenter';

/** Buildings that raise the tech tier once constructed. */
export const TIER_UNLOCKS: readonly BuildingDef[] = BUILDINGS.filter(
  (b): b is BuildingDef => b.unlocksTier !== undefined && b.unlocksTier > 0,
);

export { INFANTRY, VEHICLES, AIRCRAFT, BUILDINGS, DEFENSES };
