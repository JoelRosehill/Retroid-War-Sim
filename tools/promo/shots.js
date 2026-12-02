/**
 * The shot list for "what your gift does": one take per tier, in price order.
 *
 * Each take lands the real gift through the real feed and then waits for the
 * moment that tier is *for* — a ghost tank's first smoke, a golden tank's first
 * payout, a titan's first launch — with the camera on the thing that paid.
 * Where getting there is just driving, the war is fast-forwarded undrawn; the
 * take itself is always rendered in real video time.
 *
 * The nuke is last because it ends the map, and the editor puts a slice of it
 * first as the hook.
 */
import { CameraCfg } from '/src/core/Config.ts';
import { HeroKind } from '/src/systems/Heroes.ts';
import { IMPACT_AT } from '/src/systems/WorldEnd.ts';

const BLUE = 0;
const RED = 1;

export const log = [];
function note(line) {
  log.push(line);
  console.log(`[promo] ${line}`);
}

const of = (studio, team, defId) => studio.units(team).filter((u) => u.def.id === defId);
const centroid = (units) => ({
  gx: units.reduce((s, u) => s + u.centreX, 0) / units.length,
  gy: units.reduce((s, u) => s + u.centreY, 0) / units.length,
  elevation: units.reduce((s, u) => s + (u.groundElevation ?? 0), 0) / units.length,
});
/** The member of `units` with an enemy nearest to it. */
function nearestToFight(studio, units) {
  let best = null;
  let bestD = Infinity;
  for (const unit of units) {
    const d = studio.nearestEnemy(unit).distance;
    if (d < bestD) { bestD = d; best = unit; }
  }
  return { unit: best, distance: bestD };
}
const heroOf = (studio, kind, team) => studio.world.heroes.active()
  .find((e) => e.alive && e.team === team && e.hero?.kind === kind) ?? null;

export const SHOTS = [
  {
    id: 'rose',
    async run(studio) {
      const zone = studio.game.reinforcements.dropZone(BLUE);
      studio.aim(zone.gx, zone.gy, { zoom: 2.9, snap: true });
      studio.roll(0.5);
      return studio.take({
        id: 'rose', pre: 0.6, post: 3.2, timeout: 12,
        direct: (s, i) => {
          if (i === 6) s.gift('Rose');
          const volunteers = of(s, BLUE, 'giftVolunteer');
          if (volunteers.length > 0) s.aim(centroid(volunteers).gx, centroid(volunteers).gy, { zoom: 2.9, rate: 2 });
        },
        trigger: (s) => of(s, BLUE, 'giftVolunteer').length > 0,
      });
    },
  },
  {
    id: 'ghost',
    async run(studio) {
      studio.gift('Perfume');
      studio.gift("Let 'Em Cook", { sender: 'RED VIEWER' });
      await studio.fastForward(1);
      const spent = await studio.fastForward(45, () =>
        nearestToFight(studio, of(studio, BLUE, 'ghostTank')).distance < 9);
      note(`ghost: drove ${spent}s to the fight`);
      let subject = null;
      return studio.take({
        id: 'ghost', pre: 1.8, post: 2.8, timeout: 30,
        direct: (s, i) => {
          const tanks = of(s, BLUE, 'ghostTank');
          const smoked = tanks.find((t) => t.salvos > 0);
          subject = smoked ?? (subject?.alive ? subject : nearestToFight(s, tanks).unit);
          if (subject) s.aimEntity(subject, { zoom: 2.1, snap: i === 0, rate: 2.5 });
        },
        trigger: (s) => of(s, BLUE, 'ghostTank').some((t) => t.salvos > 0),
      });
    },
  },
  {
    id: 'golden',
    async run(studio) {
      studio.gift('Corgi');
      studio.gift('Boxing Gloves', { sender: 'RED VIEWER' });
      await studio.fastForward(1);
      const tank = () => heroOf(studio, HeroKind.GoldenTank, BLUE);
      const spent = await studio.fastForward(60, () => tank() && studio.nearestEnemy(tank()).distance < 10);
      note(`golden: drove ${spent}s to the fight`);
      return studio.take({
        id: 'golden', pre: 1.8, post: 2.4, timeout: 30,
        direct: (s, i) => { const t = tank(); if (t) s.aimEntity(t, { zoom: 2.0, snap: i === 0, rate: 2.5 }); },
        trigger: () => (tank()?.hero.bounty ?? 0) > 0,
      });
    },
  },
  {
    id: 'horde',
    async run(studio) {
      const charging = () => of(studio, BLUE, 'shockTrooper').filter((u) => u.chargeLeft > 0 && u.alive);
      let last = null;
      studio.gift("You're Amazing");
      studio.gift('Drum Genious', { sender: 'RED VIEWER' });
      await studio.fastForward(1.5);
      return studio.take({
        id: 'horde', pre: 2.0, post: 2.6, timeout: 30,
        direct: (s, i) => {
          const troops = charging();
          const all = of(s, BLUE, 'shockTrooper');
          const group = troops.length > 0 ? troops : all;
          if (group.length > 0) last = centroid(group);
          if (last) s.aim(last.gx, last.gy, { zoom: 1.9, elevation: last.elevation, snap: i === 0, rate: 1.6 });
        },
        trigger: () => charging().length >= 12,
      });
    },
  },
  {
    id: 'titan',
    async run(studio) {
      studio.gift('Galaxy');
      studio.gift('Dinosaur', { sender: 'RED VIEWER' });
      await studio.fastForward(1);
      const titan = () => studio.world.roadTitans().find((t) => t.alive && t.team === BLUE) ?? null;
      const spent = await studio.fastForward(45, () => titan() && studio.nearestEnemy(titan()).distance < 12);
      note(`titan: drove ${spent}s to the fight`);
      return studio.take({
        id: 'titan', pre: 2.2, post: 2.6, timeout: 30,
        direct: (s, i) => { const t = titan(); if (t) s.aimEntity(t, { zoom: 1.8, snap: i === 0, rate: 3 }); },
        trigger: () => (titan()?.launches ?? 0) > 0,
      });
    },
  },
  {
    id: 'blackout',
    async run(studio) {
      studio.release();
      studio.gift('Goldmine');
      return studio.take({
        id: 'blackout', pre: 3.6, post: 2.6, timeout: 12,
        trigger: (s) => s.world.blackout.view?.phase === 'fire',
      });
    },
  },
  {
    id: 'ufo',
    async run(studio) {
      studio.gift('Carousel');
      await studio.fastForward(0.5);
      // Held by reference, so a saucer shot down mid-take keeps the camera on its wreck.
      const saucer = studio.world.saucers().find((u) => u.alive && u.team === BLUE) ?? null;
      return studio.take({
        id: 'ufo', pre: 2.6, post: 2.8, timeout: 30,
        direct: (s, i) => { if (saucer) s.aimEntity(saucer, { zoom: 1.9, snap: i === 0, rate: 2 }); },
        trigger: () => saucer?.mode === 'abducting',
      });
    },
  },
  {
    id: 'colossus',
    async run(studio) {
      studio.gift('Sports Car');
      await studio.fastForward(1);
      const pair = () => studio.world.colossi().filter((c) => c.alive && c.team === BLUE);
      const spent = await studio.fastForward(150, () =>
        pair().length > 0 && nearestToFight(studio, pair()).distance < 12);
      note(`colossus: walked ${spent}s to the fight`);
      let subject = null;
      return studio.take({
        id: 'colossus', pre: 1.8, post: 2.8, timeout: 30,
        direct: (s, i) => {
          const firing = pair().find((c) => c.lancePhase > 0);
          subject = firing ?? (subject?.alive ? subject : nearestToFight(s, pair()).unit);
          if (subject) s.aimEntity(subject, { zoom: 1.5, snap: i === 0, rate: 2.5 });
        },
        trigger: () => pair().some((c) => c.lancePhase === 2),
      });
    },
  },
  {
    id: 'capital',
    async run(studio) {
      studio.gift('Interstellar');
      await studio.fastForward(0.5);
      const ship = () => studio.world.capitalShips().find((s) => s.alive && s.team === RED) ?? null;
      // The arrival is the shot: the first seconds of a hull nobody has seen yet.
      return studio.take({
        id: 'capital', pre: 3.0, post: 4.0, timeout: 40,
        direct: (s, i) => { const u = ship(); if (u) s.aimEntity(u, { zoom: 1.45, snap: i === 0, rate: 1.5 }); },
        trigger: (s, i) => i >= 90,
      });
    },
  },
  {
    id: 'skybridge',
    async run(studio) {
      studio.release();
      studio.gift('Wolf');
      return studio.take({
        id: 'skybridge', pre: 3.0, post: 3.5, timeout: 40,
        trigger: (s) => (s.world.skybridge?.impacts ?? 0) >= 12,
      });
    },
  },
  {
    id: 'nuke',
    async run(studio) {
      studio.release();
      studio.gift('T-Rex');
      return studio.take({
        id: 'nuke', pre: 3.5, post: 16, timeout: 20,
        trigger: (s) => (s.world.worldEnd?.elapsed ?? 0) >= IMPACT_AT,
      });
    },
  },
];

/**
 * Shoot the list in order, on the page's current match.
 * @param {import('./studio.js').Studio} studio
 */
export async function shootAll(studio, { warmup = 300, only = null } = {}) {
  // Past 2.4 for the infantry shots: at the regular ceiling a volunteer is
  // thirty pixels tall on a phone.
  CameraCfg.maxZoom = 3;
  if (warmup > 0) {
    await studio.fastForward(warmup);
    studio.roll(1);
    note(`warmed up to ${studio.world.elapsed.toFixed(0)}s: ${studio.units(BLUE).length} v ${studio.units(RED).length}`);
  }
  const results = [];
  for (const shot of SHOTS) {
    if (only && !only.includes(shot.id)) continue;
    const result = await shot.run(studio);
    note(`${shot.id}: ${JSON.stringify(result)}`);
    results.push(result);
  }
  return results;
}
