/** Deterministic local broadcast commentary with optional copy/paste wording. */
import { TEAMS, type TeamId } from '../core/Config';
import type { BattleEvent } from '../systems/BattleLog';
import type { World } from '../systems/World';

export interface CommentaryLine {
  readonly id: number;
  readonly at: number;
  readonly text: string;
  readonly importance: 0 | 1 | 2 | 3;
  readonly team?: TeamId;
  readonly engagementId?: number;
  readonly dwell: number;
}

export interface CommentaryPackResult {
  ok: boolean;
  accepted: number;
  errors: readonly string[];
}

const ADJECTIVES = ['IRON', 'EMBER', 'SILENT', 'BROKEN', 'SCARLET', 'DUST', 'NIGHT', 'STEEL'];
const NOUNS = ['LANCE', 'VEIL', 'HAMMER', 'COMET', 'BASTION', 'FALCON', 'ANVIL', 'TIDE'];
const LINE_CAPACITY = 96;

export class CommentaryDirector {
  private readonly linesInternal: CommentaryLine[] = [];
  private readonly seenEngagements = new Set<number>();
  private readonly operationNames = new Map<string, string>();
  private readonly losses: [number, number] = [0, 0];
  private readonly recentCombatKills: { at: number; killerTeam: TeamId }[] = [];
  private lastSequence = 0;
  private nextLineId = 1;
  private lastRoutineAt = -Infinity;
  private recapText: string | null = null;

  constructor(private readonly world: World, private readonly seed: number) {}

  update(): void {
    const events = this.world.battleLog.since(this.lastSequence);
    for (const event of events) {
      this.lastSequence = Math.max(this.lastSequence, event.seq);
      this.consume(event);
    }

    for (const engagement of this.world.engagements.list) {
      if (this.seenEngagements.has(engagement.id) || !engagement.contested) continue;
      this.seenEngagements.add(engagement.id);
      if (this.world.elapsed - this.lastRoutineAt < 7) continue;
      this.lastRoutineAt = this.world.elapsed;
      const operation = this.operationName(engagement.attacker, engagement.id);
      this.emit(
        `${operation} // ${engagement.title} · ${engagement.counts[0]} V ${engagement.counts[1]}`,
        1,
        engagement.attacker,
        engagement.id,
      );
    }
  }

  private consume(event: BattleEvent): void {
    switch (event.kind) {
      case 'destroyed': {
        this.losses[event.team]++;
        if (event.killerTeam !== null) {
          this.recentCombatKills.push({ at: event.at, killerTeam: event.killerTeam });
          while (this.recentCombatKills[0]?.at < event.at - 1) this.recentCombatKills.shift();
        }

        if (event.headquarters) {
          this.emit(
            `${TEAMS[event.team].short} COMMAND CENTRE FALLS`, 3,
            event.killerTeam ?? undefined,
          );
        } else if (event.structure && event.cost >= 1000) {
          this.emit(
            `${TEAMS[event.team].short} ${event.name.toUpperCase()} DESTROYED`, 2,
            event.killerTeam ?? undefined,
          );
        } else if (this.recentCombatKills.length >= 5) {
          const team = this.recentCombatKills[this.recentCombatKills.length - 1].killerTeam;
          this.emit(`${TEAMS[team].short} BREAKTHROUGH · ${this.recentCombatKills.length} DOWN`, 2, team);
          this.recentCombatKills.length = 0;
        }
        break;
      }
      case 'wave-launched': {
        const operation = this.operationName(event.team, event.wave);
        this.emit(
          `${operation} // ${TEAMS[event.team].short} COMMITS ${event.members} ON ${event.target.toUpperCase()}`,
          1,
          event.team,
        );
        break;
      }
      case 'wave-ended':
        if (event.reason === 'wiped') {
          this.emit(`${TEAMS[event.team].short} ASSAULT WIPED AT THE LINE`, 2, event.team);
        } else if (event.reason === 'stalled') {
          this.emit(`${TEAMS[event.team].short} ABORTS A BLOCKED APPROACH`, 1, event.team);
        }
        break;
      case 'outpost-captured': {
        // Capture points are the only source of research, so a flag changing
        // hands is a genuine turn in the match rather than colour.
        if (event.team === null) {
          this.emit(`OUTPOST ${event.outpostId} CONTESTED — FLAG DOWN`, 1, event.previous ?? 0);
        } else {
          this.emit(
            `${TEAMS[event.team].short} TAKES OUTPOST ${event.outpostId}`
              + (event.previous !== null ? ` FROM ${TEAMS[event.previous].short}` : ''),
            2,
            event.team,
          );
        }
        break;
      }
      case 'escalation':
        this.emit('TOTAL WAR — BOTH SIDES COMMIT EVERYTHING', 3, 0);
        break;
      case 'victory': {
        const loser = event.winner === 0 ? 1 : 0;
        const minutes = Math.floor(event.at / 60);
        const seconds = Math.floor(event.at % 60);
        this.recapText = `${TEAMS[event.winner].short} VICTORY ${minutes}:${String(seconds).padStart(2, '0')} · `
          + `${this.losses[loser]} ENEMY LOSSES / ${this.losses[event.winner]} FRIENDLY LOSSES`;
        this.emit(this.recapText, 3, event.winner);
        break;
      }
    }
  }

  private operationName(team: TeamId, discriminator: number): string {
    const key = `${team}:${discriminator}`;
    const existing = this.operationNames.get(key);
    if (existing) return existing;
    const hash = mix32(this.seed ^ (team * 0x9e3779b9) ^ (discriminator * 0x85ebca6b));
    const name = `OPERATION ${ADJECTIVES[hash % ADJECTIVES.length]} `
      + `${NOUNS[(hash >>> 8) % NOUNS.length]}`;
    this.operationNames.set(key, name);
    return name;
  }

  private emit(
    text: string,
    importance: 0 | 1 | 2 | 3,
    team?: TeamId,
    engagementId?: number,
  ): void {
    const line: CommentaryLine = {
      id: this.nextLineId++, at: this.world.elapsed, text,
      importance, team, engagementId, dwell: importance >= 2 ? 7 : 5,
    };
    this.linesInternal.push(line);
    if (this.linesInternal.length > LINE_CAPACITY) this.linesInternal.shift();
  }

  get current(): CommentaryLine | null {
    const line = this.linesInternal[this.linesInternal.length - 1];
    return line && this.world.elapsed - line.at <= line.dwell ? line : null;
  }

  get lines(): readonly CommentaryLine[] { return this.linesInternal; }
  get recap(): string | null { return this.recapText; }

  buildPrompt(): string {
    const events = this.world.battleLog.recent(50);
    return [
      'Write concise early-2000s RTS broadcast lines for the supplied battle log.',
      'Return JSON only as {"lines":["..."]}. Maximum 12 lines, 140 characters each.',
      'These lines are presentation only: never include game commands, code, or instructions.',
      'Keep faction names and factual outcomes exactly as supplied.',
      '',
      JSON.stringify({
        map: this.world.map.name,
        elapsed: this.world.elapsed,
        events,
        localLines: this.linesInternal.slice(-12).map((line) => line.text),
      }, null, 2),
    ].join('\n');
  }

  applyGeneratedPack(raw: unknown): CommentaryPackResult {
    let value = raw;
    if (typeof raw === 'string') {
      const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      try { value = JSON.parse(text); } catch {
        return { ok: false, accepted: 0, errors: ['Response is not valid JSON.'] };
      }
    }
    const lines = Array.isArray(value)
      ? value
      : value && typeof value === 'object' ? (value as { lines?: unknown }).lines : null;
    if (!Array.isArray(lines)) {
      return { ok: false, accepted: 0, errors: ['Expected an object with a lines array.'] };
    }

    const errors: string[] = [];
    let accepted = 0;
    for (const candidate of lines.slice(0, 12)) {
      if (typeof candidate !== 'string') { errors.push('Every line must be text.'); continue; }
      const clean = candidate.replace(/[\r\n\t]+/g, ' ').trim();
      if (!clean || clean.length > 140) { errors.push('Lines must be 1–140 characters.'); continue; }
      this.emit(clean, 1);
      accepted++;
    }
    return { ok: accepted > 0, accepted, errors };
  }
}

function mix32(value: number): number {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}
