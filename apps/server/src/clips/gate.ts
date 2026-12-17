import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The one door to YouTube for everything that starts yt-dlp: searches, subtitles, downloads.
 * Requests start one after another with a pause between them, and when YouTube turns this address away
 * it is left alone for a while. Nothing here tries to get around a refusal.
 */

/** Between the starts of two requests. At 3 seconds YouTube began to refuse after some 25 of them (17.12.2026), and a rest costs more than going slowly. */
const GAP_MS = 6_000;
/** Every refusal doubles the pause up to this many times; good answers bring it back little by little. */
const SLOWEST = 4;
const REFUSALS_TO_REST = 3;
/** Right after a rest, with no good answer in between. One alone may be about that video: the next one often opens. */
const REFUSALS_AFTER_REST = 2;
/** The refusals are counted among so many last answers. */
const LAST_ANSWERS = 6;
const REST_MS = 15 * 60_000;
/** When it refuses again right after a rest, the next rest is twice as long, up to this. */
const LONGEST_REST_MS = 2 * 3_600_000;
/** A restart of the dispatcher must not cut the rest short. */
const REST_FILE = join(tmpdir(), 'xdao-youtube-rest.txt');

export class YouTubeRests extends Error {
  constructor() {
    super('YouTube сейчас не отдаёт ролики этому серверу. Панель подождёт от четверти часа до двух, потом попробуйте ещё раз.');
  }
}

/** What YouTube answers to an address it has had enough of. Trouble with one video (age, members only) sounds different. */
export const refusedHere = (message: string) => /confirm you.{1,5}re not a bot/i.test(message);

/** For the panel's server, which is another program: until when YouTube is left alone, or null. */
export function youtubeRestUntil(now = Date.now()): number | null {
  try {
    const until = Number(readFileSync(REST_FILE, 'utf8').split(' ')[0]);
    return until > now ? until : null;
  } catch {
    return null;
  }
}

export class Gate {
  private line: Promise<unknown> = Promise.resolve();
  private nextAt = 0;
  private restUntil = 0;
  private answers: boolean[] = [];
  private slow = 1;
  /** The length of the last rest, until an answer comes that is not a refusal. */
  private lastRestMs = 0;

  constructor(
    private readonly gapMs: number,
    private readonly now: () => number = Date.now,
    private readonly file: string | null = null,
  ) {
    if (!file) return;
    try {
      const [until, length] = readFileSync(file, 'utf8').split(' ').map(Number);
      // A rest that ended long ago says nothing about today.
      if (until! > now() - LONGEST_REST_MS && until! <= now() + LONGEST_REST_MS) {
        this.restUntil = until!;
        this.lastRestMs = length! || 0;
      }
    } catch {
      // No rest was ever needed.
    }
  }

  resting(): boolean {
    return this.now() < this.restUntil;
  }

  /**
   * Waits for its turn, then runs one request. Throws YouTubeRests instead while YouTube is left alone.
   * YouTube answers searches even when it gives no videos: a good answer to one (`isSearch`) proves nothing.
   */
  async through<T extends { stderr: string }>(request: () => Promise<T>, isSearch = false): Promise<T> {
    const turn = this.line.then(async () => {
      if (this.resting()) throw new YouTubeRests();
      const wait = this.nextAt - this.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.nextAt = this.now() + this.gapMs * this.slow;
    });
    this.line = turn.catch(() => undefined);
    await turn;
    const answer = await request();
    const refused = refusedHere(answer.stderr);
    if (refused || !isSearch) this.note(refused);
    return answer;
  }

  private note(refused: boolean): void {
    // Requests begun before the rest still answer during it: they must not make it longer.
    if (this.resting()) return;
    this.slow = refused ? Math.min(this.slow * 2, SLOWEST) : Math.max(this.slow * 0.9, 1);
    this.answers = [...this.answers, refused].slice(-LAST_ANSWERS);
    if (!refused) this.lastRestMs = 0;
    if (this.answers.filter(Boolean).length < (this.lastRestMs > 0 ? REFUSALS_AFTER_REST : REFUSALS_TO_REST)) return;
    this.answers = [];
    this.lastRestMs = this.lastRestMs > 0 ? Math.min(this.lastRestMs * 2, LONGEST_REST_MS) : REST_MS;
    this.restUntil = this.now() + this.lastRestMs;
    try {
      if (this.file) writeFileSync(this.file, `${this.restUntil} ${this.lastRestMs}`);
    } catch {
      // The rest is kept in memory anyway.
    }
    console.error(`${new Date(this.now()).toISOString()} [клипы] YouTube отказывает этому серверу, перерыв ${this.lastRestMs / 60_000} минут`);
  }
}

export const youtube = new Gate(GAP_MS, Date.now, REST_FILE);
