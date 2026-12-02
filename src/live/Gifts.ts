/**
 * What a gift means in the war.
 *
 * The one place the mapping lives, shared by the middleware and the engine, so a
 * gift cannot mean a tank on one side of the socket and a soldier on the other.
 *
 * Deliberately expressed as *engine content* rather than as generic actions: the
 * roster already has thirty-odd unit types, and a live stream is a good reason to
 * put the interesting ones on screen rather than to invent parallel ones.
 */
import type { TeamId } from '../core/Config';
import { BuffKind } from '../systems/Buffs';

/** What arriving support does to the battlefield. */
export type GiftEffect =
  /** Add units to the sender's side, deployed at its headquarters. */
  /**
   * Add units to the sender's side, deployed at its headquarters.
   *
   * `cohort` hands the whole order to the march scheduler in one piece instead
   * of draining it body by body — see `HordeRelease`. The bodies, the count and
   * the total release time are identical either way; only the cadence differs.
   */
  | {
    kind: 'units'; unitId: string; count: number; cohort?: boolean;
    /**
     * Hand the order to the muster scheduler instead of the drop zone.
     *
     * Same bodies, same count — but they stand up where this side's own dead
     * fell rather than walking out of the base. See `MusterRelease`. Nothing
     * about the unit changes: this decides *where* and *how* twelve ordinary
     * heavy gunners arrive, and nothing else.
     */
    muster?: boolean;
    /**
     * Deploy these as *named* machines rather than as anonymous reinforcement.
     *
     * The only reason TITAN is a `units` effect with a count rather than a
     * `commander` is that it delivers two, and each has to carry its own name,
     * its own serial and its own record. This flag routes them through the
     * hero path so they do — `-01` and `-02` for the first gift, `-03` and
     * `-04` for the same donor's next one, off the serial counter that already
     * keys on `team:kind:donor`.
     */
    lance?: boolean;
    /**
     * Deliver these out of a mothership rather than from the drop zone.
     *
     * The craft are ordinary heavy bombers and stay ordinary heavy bombers —
     * this decides only what the sky does while they arrive. See
     * `SetPieceDirector`, and note the global lock: a second gift queues rather
     * than darkening the map twice at once.
     */
    mothership?: boolean;
  }
  /** Add one high-value unit that fights as a rallying point. */
  | { kind: 'commander'; unitId: string }
  /** A strike at the centre of the fighting, owned by the sender's side. */
  | { kind: 'strike'; unitId: string }
  /** Coins straight into that side's treasury, spent by its own commander. */
  | { kind: 'treasury'; coins: number }
  /**
   * A timed advantage for the whole side, with the sender's name on screen.
   *
   * The middle of the ladder, and the part that makes chat talk to each other:
   * a buff is felt by everyone on that team, so it earns the sender thanks by
   * name — and gives the other side something specific to answer.
   */
  | { kind: 'buff'; buff: BuffKind }
  /**
   * End the world. Not a strike, and deliberately not expressed as one.
   *
   * Every other effect in this table asks the simulation to do something to one
   * side. This one terminates the match with no winner — see `WorldEnd` — so it
   * is its own kind rather than a `strike` with a large number attached. A
   * weapon and a match-ender are different things, and giving them the same
   * shape is how the first one quietly becomes the second.
   */
  | { kind: 'worldEnd' }
  /**
   * A complete three-wave air/ground operation.
   *
   * Kept out of `units` on purpose. SKYBRIDGE owns a fifty-second clock,
   * chooses five live targets, resolves hundreds of budgeted impacts, lands a
   * combined-arms force and leaves a killable command platform behind. Treating
   * that as forty ordinary queue entries is how its phases, donor credit and
   * replication would immediately drift apart.
   */
  | { kind: 'skybridge' }
  /**
   * A capital ship, on station for the rest of the match.
   *
   * Its own kind rather than a `units` effect with a `mothership` flag, which
   * is what it used to be. That flag described a *crossing* — a prop that flew
   * over, dropped three bombers out of its bays and left. This does not deliver
   * anything; it arrives and stays, and what it delivers afterwards is its own
   * business. See `Mothership`.
   */
  | { kind: 'capital' }
  /**
   * A saucer, which takes people and can be made to give them back.
   *
   * Its own kind rather than a `commander` effect pointing at a unit id, which
   * is what it used to be — the tier spawned a gunship whose only alien quality
   * was a beam played over corpses it had already made. Nothing about that could
   * be reversed, and reversibility is the entire product at this price. See
   * `Saucer`.
   */
  | { kind: 'saucer' }
  /**
   * Four aimed EMP strikes, and the damage never heals.
   *
   * Its own kind rather than a `strike` effect pointing at `empDrone`, which is
   * what it used to be — a thousand coins bought a helicopter that fired four
   * pulses at whatever it happened to fly over and switched a few machines off
   * for three and a half seconds. The tier had no aim and left no mark. This
   * one picks the enemy's four heaviest positions on camera, takes the whole
   * broadcast to do it, and ruins what it hits for the rest of the match. See
   * `Blackout`.
   */
  | { kind: 'blackout' };

export interface GiftDef {
  /** TikTok's own name for the gift, matched case-insensitively. */
  readonly name: string;
  /**
   * Which side this gift fights for; null when the gift is unrecognised.
   *
   * The gift picks the team, not the sender — that is what makes the chat two
   * armies rather than one donation pile. Every tier is a *pair*: one gift per
   * side, same price, identical effect, so the table cannot hand either team an
   * advantage. The moment blue's 199-coin gift is better than red's, the war is
   * decided here instead of on the battlefield.
   *
   * Null means "TikTok sent something not in this table" — hundreds exist and
   * more appear constantly. The caller decides the side in that case; see
   * `LiveFeed`.
   */
  readonly team: TeamId | null;
  /** Coin value, for the on-screen guide and for ordering the legend. */
  readonly coins: number;
  /** Short label for the overlay: "SOLDIER", "TANK", "NUKE". */
  readonly label: string;
  /** One line telling a viewer what their coins actually do. */
  readonly blurb: string;
  readonly effect: GiftEffect;
}

/**
 * The gift table.
 *
 * Costs are TikTok's real coin values. The effects scale with them roughly
 * linearly in battlefield value rather than in unit count — a thousand-coin gift
 * that spawned a thousand riflemen would end the match on the spot and cost the
 * stream its next hour of content.
 */
/** The two sides, named here so the table below reads as pairs. */
const BLUE = 0 as TeamId;
const RED = 1 as TeamId;

export const GIFTS: readonly GiftDef[] = [
  {
    name: 'Rose', coins: 1, team: BLUE, label: 'SQUAD',
    blurb: 'Three volunteers under your flag',
    effect: { kind: 'units', unitId: 'giftVolunteer', count: 3 },
  },
  {
    name: 'GG', coins: 1, team: RED, label: 'SQUAD',
    blurb: 'Three volunteers under your flag',
    effect: { kind: 'units', unitId: 'giftVolunteer', count: 3 },
  },
  /*
   * The blurb names the mechanic, because the mechanic is the whole tier.
   *
   * "They heal half again as fast" described a number nobody could see. What
   * this actually buys is the only thing in the game that undoes a casualty:
   * men who would have died are on the ground for twelve seconds instead, and
   * a medic that reaches one puts him back on his feet. See `Medic`.
   */
  {
    name: 'Finger Heart', coins: 5, team: BLUE, label: 'MEDICS',
    blurb: 'Three medics — your dead get twelve seconds to be saved',
    effect: { kind: 'units', unitId: 'fieldMedic', count: 3 },
  },
  {
    name: 'Heart Me', coins: 5, team: RED, label: 'MEDICS',
    blurb: 'Three medics — your dead get twelve seconds to be saved',
    effect: { kind: 'units', unitId: 'fieldMedic', count: 3 },
  },
  {
    name: 'Rosa', coins: 10, team: BLUE, label: 'SNIPER',
    blurb: 'A sniper takes the high ground',
    effect: { kind: 'units', unitId: 'giftSniper', count: 1 },
  },
  {
    name: 'Dolphin', coins: 10, team: RED, label: 'SNIPER',
    blurb: 'A sniper takes the high ground',
    effect: { kind: 'units', unitId: 'giftSniper', count: 1 },
  },
  {
    name: 'Perfume', coins: 20, team: BLUE, label: 'ARMOUR',
    blurb: 'Three ghost tanks — hit one and it vanishes into smoke',
    effect: { kind: 'units', unitId: 'ghostTank', count: 3 },
  },
  {
    name: "Let 'Em Cook", coins: 20, team: RED, label: 'ARMOUR',
    blurb: 'Three ghost tanks — hit one and it vanishes into smoke',
    effect: { kind: 'units', unitId: 'ghostTank', count: 3 },
  },
  {
    name: 'Paper Crane', coins: 99, team: BLUE, label: 'AIMBOT',
    blurb: 'Your side cannot miss — 30 seconds',
    effect: { kind: 'buff', buff: BuffKind.Aimbot },
  },
  {
    name: 'Hat and Mustache', coins: 99, team: RED, label: 'AIMBOT',
    blurb: 'Your side cannot miss — 30 seconds',
    effect: { kind: 'buff', buff: BuffKind.Aimbot },
  },
  {
    name: 'Little Crown', coins: 99, team: BLUE, label: 'ALIEN SQUAD',
    blurb: 'Plasma troopers drop in',
    effect: { kind: 'units', unitId: 'plasmaTrooper', count: 5 },
  },
  {
    name: 'Cap', coins: 99, team: RED, label: 'ALIEN SQUAD',
    blurb: 'Plasma troopers drop in',
    effect: { kind: 'units', unitId: 'plasmaTrooper', count: 5 },
  },
  {
    name: 'Sunglasses', coins: 199, team: BLUE, label: 'RAGE',
    blurb: 'Faster guns and faster legs — 20 seconds',
    effect: { kind: 'buff', buff: BuffKind.Rage },
  },
  {
    name: 'Hearts', coins: 199, team: RED, label: 'RAGE',
    blurb: 'Faster guns and faster legs — 20 seconds',
    effect: { kind: 'buff', buff: BuffKind.Rage },
  },
  {
    name: 'Panther Paws', coins: 199, team: BLUE, label: 'IRON WALL',
    blurb: 'Half damage taken — 20 seconds',
    effect: { kind: 'buff', buff: BuffKind.IronWall },
  },
  {
    name: 'Hanging Lights', coins: 199, team: RED, label: 'IRON WALL',
    blurb: 'Half damage taken — 20 seconds',
    effect: { kind: 'buff', buff: BuffKind.IronWall },
  },
  {
    name: 'Corgi', coins: 299, team: BLUE, label: 'GOLDEN TANK',
    blurb: 'A gilded tank with your name on it — every kill pays in gold',
    effect: { kind: 'commander', unitId: 'heavyTank' },
  },
  {
    name: 'Boxing Gloves', coins: 299, team: RED, label: 'GOLDEN TANK',
    blurb: 'A gilded tank with your name on it — every kill pays in gold',
    effect: { kind: 'commander', unitId: 'heavyTank' },
  },
  /*
   * The blurb was true about the multiplier and false about the outcome.
   *
   * "The base floods out units" described a x3 rate applied to a queue that was
   * almost always empty — measured on a real match, thirty seconds of it
   * produced three units against a control's three. The tier now fills the
   * queues itself, so the sentence finally describes what happens, and the
   * second clause is the part that changed. See `ProductionSystem.flood`.
   */
  {
    name: 'Money Gun', coins: 500, team: BLUE, label: 'OVERCLOCK',
    blurb: 'Every factory runs flat out for 30 seconds — the queues never run dry',
    effect: { kind: 'buff', buff: BuffKind.Overclock },
  },
  {
    name: 'Star Map Polaris', coins: 500, team: RED, label: 'OVERCLOCK',
    blurb: 'Every factory runs flat out for 30 seconds — the queues never run dry',
    effect: { kind: 'buff', buff: BuffKind.Overclock },
  },
  {
    name: "You're Amazing", coins: 500, team: BLUE, label: 'HORDE',
    blurb: 'Twenty shock troopers land screaming and charge',
    effect: { kind: 'units', unitId: 'shockTrooper', count: 20, cohort: true },
  },
  {
    name: 'Drum Genious', coins: 500, team: RED, label: 'HORDE',
    blurb: 'Twenty shock troopers land screaming and charge',
    effect: { kind: 'units', unitId: 'shockTrooper', count: 20, cohort: true },
  },
  {
    name: 'Galaxy', coins: 1000, team: BLUE, label: 'ROAD TITAN',
    blurb: 'Your named war car hunts, rams and launches enemies',
    effect: { kind: 'commander', unitId: 'roadTitan' },
  },
  {
    name: 'Dinosaur', coins: 1000, team: RED, label: 'ROAD TITAN',
    blurb: 'Your named war car hunts, rams and launches enemies',
    effect: { kind: 'commander', unitId: 'roadTitan' },
  },
  /*
   * The blurb names the permanence, because the permanence is what changed.
   *
   * "Four EMP pulses — enemy machines only" was true and was worth nothing: it
   * described three and a half seconds of downtime on whatever a drone flew
   * over. What a thousand coins buys now is four places on the map chosen for
   * being the enemy's heaviest, and everything in them ruined for good. That is
   * a sentence somebody would read twice, and unlike the old one it is a claim
   * the match can still be checked against an hour later.
   */
  {
    name: 'Goldmine', coins: 1000, team: BLUE, label: 'BLACKOUT',
    blurb: 'Four aimed EMP strikes — whatever they hit never works again',
    effect: { kind: 'blackout' },
  },
  {
    name: 'Blooming Ribbons', coins: 1000, team: RED, label: 'BLACKOUT',
    blurb: 'Four aimed EMP strikes — whatever they hit never works again',
    effect: { kind: 'blackout' },
  },
  /*
   * The blurb states the bet, because the bet is what is being sold.
   *
   * "Craft descend and take people away" described a beam. This describes a
   * wager with a losing condition the buyer can watch happen, which is the
   * honest version and also the more interesting sentence.
   */
  {
    name: 'Carousel', coins: 1999, team: BLUE, label: 'UFO',
    blurb: 'It captures twelve alive — shoot it down and they walk home',
    effect: { kind: 'saucer' },
  },
  {
    name: 'Mystery Firework', coins: 1999, team: RED, label: 'UFO',
    blurb: 'It captures twelve alive — shoot it down and they walk home',
    effect: { kind: 'saucer' },
  },
  /* SKYBRIDGE replaces the undersized twelve-man RESURRECTION tier outright. */
  {
    name: 'Wolf', coins: 5500, team: BLUE, label: 'SKYBRIDGE',
    blurb: 'Three waves: carpet bombing, assault drop, command platform',
    effect: { kind: 'skybridge' },
  },
  {
    name: 'Desert Wolf', coins: 5500, team: RED, label: 'SKYBRIDGE',
    blurb: 'Three waves: carpet bombing, assault drop, command platform',
    effect: { kind: 'skybridge' },
  },
  /* Two laser Colossi. The 1,000-coin ROAD TITAN is a different chassis and fantasy. */
  {
    name: 'Sports Car', coins: 7000, team: BLUE, label: 'TITAN',
    blurb: 'Two laser colossi. Where they fall, their statues stay',
    effect: { kind: 'units', unitId: 'colossus', count: 2, lance: true },
  },
  {
    name: 'Black Swan', coins: 7000, team: RED, label: 'TITAN',
    blurb: 'Two laser colossi. Where they fall, their statues stay',
    effect: { kind: 'units', unitId: 'colossus', count: 2, lance: true },
  },
  /*
   * The tier that stopped under-promising and had to be rebuilt to match.
   *
   * "The mothership arrives. It does not come empty" was an honest sentence
   * about a dishonest gift: what arrived was a prop with no hit points, no
   * weapons and no ability to be touched, which crossed the sky in six seconds
   * and left three ordinary heavy bombers behind it. Every word was true and
   * the tier was still the worst value on the board.
   *
   * It is a capital ship now — armed, targetable, killable, and on station for
   * the rest of the match. The three bombers are gone; the ship is the gift.
   * See `Mothership`, and note that its *killability* is the balance design
   * rather than a concession to it.
   */
  /*
   * Two sentences, failing differently.
   *
   * "The mothership arrives" was rescuable the way UFO's "craft descend" was:
   * a hull that crosses, deploys and leaves without ever being a combatant
   * costs nothing mechanically and makes the clause literally true. See
   * `SetPieceDirector`.
   *
   * "Nothing it kills stays dead" was not rescuable at any price. It describes
   * a reanimation mechanic that does not exist, that RESURRECTION already
   * established this game will not build, and that at 10,000 coins would have
   * been the largest balance change in the table by a distance. So the sentence
   * went, and what replaced it is what the tier actually delivers.
   *
   * The 0.45 value/coin remains a pricing question and is untouched here — no
   * fourth bomber, no extra payload.
   */
  {
    name: 'Sunset Speedway', coins: 10000, team: BLUE, label: 'INVASION',
    blurb: 'A capital ship arrives, and it stays',
    effect: { kind: 'capital' },
  },
  {
    name: 'Interstellar', coins: 10000, team: RED, label: 'INVASION',
    blurb: 'A capital ship arrives, and it stays',
    effect: { kind: 'capital' },
  },
  /*
   * The one blurb in the table that never needed rewriting.
   *
   * ## The argument that reversed
   *
   * This tier used to be the only one the engine was written to defeat.
   * `SimEntity.strikeFloor` existed for the sole purpose of stopping a one-shot
   * munition from taking a headquarters below a tenth of its health, the copy
   * said "it ends the map", and a named function in the codebase said no. So
   * the sentence was changed to something the weapon could actually deliver —
   * "it will not end the war, it will end that hill" — and the clamp was taught
   * to announce itself rather than hiding. See `Clamps`.
   *
   * That was the right call *while ending a match meant somebody won it*. A
   * purchasable victory turns the broadcast into a credit-card contest and
   * decides the war at this table instead of on the battlefield.
   *
   * This gift no longer produces a winner. Both armies are annihilated, both
   * headquarters go, no victory and no defeat is recorded, and the match
   * terminates with `no-result`. Money cannot buy a win because there is no win
   * on offer — it buys the apocalypse, which is a different product and a
   * legitimate one. The floor stays exactly as strong for everything else; see
   * `SimEntity.annihilate` for why the exemption cannot leak.
   *
   * So the original sentence goes back, unsoftened, and it is now literally
   * true. It is also the only gift on the board worth 25,999 coins.
   */
  {
    name: 'T-Rex', coins: 25999, team: BLUE, label: 'NUKE',
    blurb: 'It ends the map',
    effect: { kind: 'worldEnd' },
  },
  {
    name: "Adam's Dream", coins: 25999, team: RED, label: 'NUKE',
    blurb: 'It ends the map',
    effect: { kind: 'worldEnd' },
  },
];

const BY_NAME = new Map(GIFTS.map((gift) => [gift.name.toLowerCase(), gift]));

/** Unknown gifts still count for something, scaled by what they cost. */
export function giftFor(name: string, coins: number): GiftDef {
  const known = BY_NAME.get(name.trim().toLowerCase());
  if (known) return known;

  /*
   * TikTok has hundreds of gifts and adds more constantly, so an unrecognised
   * one must never be dropped — a viewer who spent coins and saw nothing happen
   * is the worst outcome this system can produce. Value decides the effect.
   */
  /*
   * Deliberately tops out at an orbital strike, however much was spent.
   *
   * An unrecognised gift is one TikTok added since this table was written, and
   * the mapping from a coin value to an effect is a guess. Guessing "end the
   * match with no result" would let a gift nobody has ever heard of terminate a
   * war, which is a decision that has to be *chosen* — by name, at the top of
   * this file, at a price the audience can see. See the NUKE entries.
   */
  if (coins >= 5000) {
    return {
      name, coins, team: null, label: 'ORBITAL STRIKE', blurb: 'Orbital lance',
      effect: { kind: 'strike', unitId: 'orbitalStrike' },
    };
  }
  if (coins >= 1000) {
    return {
      name, coins, team: null, label: 'CRUISE MISSILE', blurb: 'A missile onto the battle',
      effect: { kind: 'strike', unitId: 'cruiseMissile' },
    };
  }
  if (coins >= 300) {
    return {
      name, coins, team: null, label: 'BOMBER', blurb: 'A heavy bomber',
      effect: { kind: 'commander', unitId: 'heavyBomber' },
    };
  }
  if (coins >= 50) {
    return {
      name, coins, team: null, label: 'HEAVY GUNNER', blurb: 'A heavy gunner',
      effect: { kind: 'commander', unitId: 'heavyGunner' },
    };
  }
  if (coins >= 25) {
    return {
      name, coins, team: null, label: 'TANK', blurb: 'A light tank',
      effect: { kind: 'units', unitId: 'lightTank', count: 1 },
    };
  }
  return {
    name, coins, team: null, label: 'SOLDIER', blurb: 'Riflemen for the line',
    effect: { kind: 'units', unitId: 'rifleman', count: Math.max(1, Math.min(5, coins)) },
  };
}

/** One gift event, as it crosses the wire. Kept flat and primitive on purpose. */
export interface LiveEvent {
  readonly kind: 'gift' | 'join' | 'like';
  readonly team: TeamId;
  readonly giftName: string;
  readonly coins: number;
  /** Combo size. TikTok sends streaks; this is the whole streak, once. */
  readonly count: number;
  readonly sender: string;
  /** Server clock, for ordering and for dropping stale events after a stall. */
  readonly at: number;
  /**
   * Set by the test source. Real gifts never carry it.
   *
   * Carried all the way to the screen so a synthetic feed announces itself to
   * whoever is watching, rather than depending on someone remembering which flag
   * the middleware was started with.
   */
  readonly simulated?: boolean;
}
