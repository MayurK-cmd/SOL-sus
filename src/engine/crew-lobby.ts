import { COLOURS, FPS, type Colour } from "./constants";
import { matchCast } from "./personalities";
import { shuffle } from "./rng";

export interface LobbyAgent {
  colour: Colour;
  name: string;
  ready: boolean;
}

export interface CrewView {
  assign: Record<number, Colour>;
  agents: LobbyAgent[];
  countdown: number | null;
}

const JOIN_TICKS = FPS / 2;
const COUNTDOWN_TICKS = 3 * FPS;

/** Solo and server rooms advance the same clock. No simulation runs in the lobby. */
export class CrewLobby {
  private readonly colours = shuffle(Math.random, [...COLOURS]);
  private fixed = new Set<number>();
  private bots: Omit<LobbyAgent, "ready">[] = [];
  private elapsed = 0;
  private remaining: number | null = null;
  assign: Record<number, Colour> = {};

  constructor(readonly seed: number, private readonly solo = false) {}

  setPlayers(players: readonly { id: number; colour: Colour | null }[]) {
    this.cancelCountdown();
    const reserved = new Set(players.map(p => p.colour));
    const free = this.colours.filter(c => !reserved.has(c));
    const assign: Record<number, Colour> = {};
    // Keep random seats stable when someone else joins or changes colour.
    for (const { id, colour } of players) {
      if (colour) assign[id] = colour;
      else if (!this.fixed.has(id)) {
        const previous = free.indexOf(this.assign[id]);
        if (previous !== -1) assign[id] = free.splice(previous, 1)[0];
      }
    }
    for (const { id } of players) {
      if (assign[id]) continue;
      // Switching back to Random should produce a fresh colour if one is free.
      // Take from the back so a friend joining mid-fill replaces an unseen bot first.
      const index = free.at(-1) === this.assign[id] && free.length > 1 ? -2 : -1;
      assign[id] = free.splice(index, 1)[0];
    }
    this.fixed = new Set(players.filter(p => p.colour).map(p => p.id));
    this.assign = assign;

    const player = this.solo && players.length ? assign[players[0].id] : "Red";
    const { profiles } = matchCast(this.seed, player);
    const botColours = this.solo ? [...profiles.keys()].filter(c => free.includes(c)) : free;
    this.bots = botColours.map(colour => ({ colour, name: profiles.get(colour)!.name }));
    this.elapsed = Math.min(this.elapsed, this.fillTicks);
  }

  private get fillTicks() { return this.bots.length ? (this.bots.length + 1) * JOIN_TICKS : 0; }
  private get countdown() { return this.remaining === null ? null : Math.ceil(this.remaining / FPS); }
  get done() { return this.remaining === 0; }
  cancelCountdown() { this.remaining = null; }

  /** One agent joins per interval and readies on the next. Broadcast only visible changes. */
  advance(ticks: number, allHumansReady: boolean): boolean {
    const before = this.countdown;
    const previousStep = Math.floor(this.elapsed / JOIN_TICKS);
    const joining = Math.min(ticks, this.fillTicks - this.elapsed);
    this.elapsed += joining;
    if (!allHumansReady || this.elapsed < this.fillTicks) this.cancelCountdown();
    else this.remaining = Math.max(0, (this.remaining ?? COUNTDOWN_TICKS) - (ticks - joining));
    return before !== this.countdown || previousStep !== Math.floor(this.elapsed / JOIN_TICKS);
  }

  view(): CrewView {
    const step = Math.floor(this.elapsed / JOIN_TICKS);
    const agents = this.bots.slice(0, step).map((bot, i) => ({ ...bot, ready: i + 1 < step }));
    return { agents, assign: this.assign, countdown: this.countdown };
  }
}
