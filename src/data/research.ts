/**
 * The technology tree.
 *
 * A faction opens with rifles, engineers and a command post — nothing else.
 * Everything past that has to be researched, and research is paid for in points
 * that only come from the four contested outposts on the map. That is the point
 * of the system: teching up is not a private economic decision made safely
 * inside your own base, it is a claim on ground the other side wants, and
 * losing it stops your tech dead.
 *
 * Research supersedes the old `tier` field as the gate. `tier` survives in the
 * entity data as an ordering hint and for the HUD's readout.
 */

export interface TechNode {
  readonly id: string;
  readonly name: string;
  /** Research points required. */
  readonly cost: number;
  /** Nodes that must be complete first. */
  readonly requires: readonly string[];
  /** Entity ids this unlocks for production or construction. */
  readonly unlocks: readonly string[];
  /** Column in the rendered tree; roughly "how deep". */
  readonly depth: number;
  readonly blurb: string;
}

/** Available from the first second, with no research at all. */
export const STARTING_UNLOCKS: readonly string[] = [
  'commandCenter', 'barracks', 'miningRig', 'supplyDepot', 'powerGenerator',
  'wall', 'gate', 'barbedWire', 'apMine',
  'rifleman', 'engineer', 'scout', 'medic',
];

export const TECH_TREE: readonly TechNode[] = [
  // --- Opening branches -----------------------------------------------------
  {
    id: 'smallArms', name: 'Small Arms Doctrine', cost: 40, depth: 0,
    requires: [],
    unlocks: ['heavyGunner', 'sniper', 'flamethrower', 'sniperTower'],
    blurb: 'Specialist infantry and the tower to put them in.',
  },
  {
    id: 'fieldEngineering', name: 'Field Engineering', cost: 45, depth: 0,
    requires: [],
    unlocks: ['mgTurret', 'bunker', 'atMine', 'repairBay'],
    blurb: 'Prepared positions, mines and a place to patch armour.',
  },
  {
    id: 'logistics', name: 'Logistics Corps', cost: 50, depth: 0,
    requires: [],
    unlocks: ['lightJeep', 'supplyTruck', 'radar', 'hospital'],
    blurb: 'Wheels, supply and the first real map awareness.',
  },

  // --- Second rank ----------------------------------------------------------
  {
    id: 'armouredWarfare', name: 'Armoured Warfare', cost: 90, depth: 1,
    requires: ['logistics'],
    unlocks: ['vehicleFactory', 'lightTank', 'apc', 'engineerVehicle', 'radarMobile'],
    blurb: 'A factory, and the tanks and carriers to fill it.',
  },
  {
    id: 'antiArmour', name: 'Anti-Armour Munitions', cost: 80, depth: 1,
    requires: ['smallArms'],
    unlocks: ['antiTank', 'mortarPit'],
    blurb: 'Rockets and indirect fire for anything with plating.',
  },
  {
    id: 'appliedScience', name: 'Applied Science', cost: 100, depth: 1,
    requires: ['fieldEngineering'],
    unlocks: ['researchStation', 'commsHub'],
    blurb: 'Own laboratories. Raises the rate every outpost pays.',
  },

  // --- Third rank -----------------------------------------------------------
  {
    id: 'rotaryWing', name: 'Rotary Wing', cost: 140, depth: 2,
    requires: ['armouredWarfare'],
    unlocks: ['helipad', 'attackHelicopter', 'transportChopper', 'scoutDrone'],
    blurb: 'Helipads, gunships and eyes that ignore the ground.',
  },
  {
    id: 'heavyOrdnance', name: 'Heavy Ordnance', cost: 150, depth: 2,
    requires: ['antiArmour'],
    unlocks: ['heavyTank', 'artilleryTruck', 'artilleryCannon', 'samSite', 'antiAirBattery'],
    blurb: 'Heavy armour, tube artillery and the guns that answer aircraft.',
  },
  {
    id: 'directedEnergy', name: 'Directed Energy', cost: 160, depth: 2,
    requires: ['appliedScience'],
    unlocks: ['techLab', 'laserDefense', 'empTrap', 'empDrone'],
    blurb: 'Beam emplacements and electronic warfare.',
  },

  // --- Fourth rank ----------------------------------------------------------
  {
    id: 'airSuperiority', name: 'Air Superiority', cost: 210, depth: 3,
    requires: ['rotaryWing'],
    unlocks: ['airfield', 'fighterJet', 'interceptor'],
    blurb: 'A real airfield, and fighters to contest the sky over it.',
  },
  {
    id: 'strategicStrike', name: 'Strategic Strike', cost: 260, depth: 3,
    requires: ['heavyOrdnance', 'airSuperiority'],
    unlocks: ['heavyBomber', 'gunship', 'silo', 'cruiseMissile'],
    blurb: 'Bombers, gunships and missiles launched from home.',
  },
  {
    id: 'prototypeArms', name: 'Prototype Arms', cost: 300, depth: 3,
    requires: ['directedEnergy'],
    unlocks: ['mechWalker', 'railgunTurret', 'commando', 'droneOperator', 'hovercraft'],
    blurb: 'Walkers, railguns and the special-forces programme.',
  },

  // --- Capstone -------------------------------------------------------------
  {
    id: 'orbitalCommand', name: 'Orbital Command', cost: 420, depth: 4,
    requires: ['strategicStrike', 'prototypeArms'],
    unlocks: ['orbitalRocket', 'orbitalStrike'],
    blurb: 'Fire support from outside the atmosphere.',
  },
];

export const TECH_BY_ID: ReadonlyMap<string, TechNode> = new Map(
  TECH_TREE.map((node) => [node.id, node]),
);

/** Which node unlocks a given entity, or null when it needs no research. */
const UNLOCKED_BY = new Map<string, string>();
for (const node of TECH_TREE) {
  for (const entityId of node.unlocks) UNLOCKED_BY.set(entityId, node.id);
}

export function techGating(entityId: string): string | null {
  return UNLOCKED_BY.get(entityId) ?? null;
}

/** Sanity net: every entity should be either free at start or reachable. */
export function unreachableEntityIds(allIds: readonly string[]): string[] {
  const free = new Set(STARTING_UNLOCKS);
  return allIds.filter((id) => !free.has(id) && !UNLOCKED_BY.has(id));
}
