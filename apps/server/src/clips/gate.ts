import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasCookies } from './cookies';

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
/**
 * Searches are another matter than videos: on 19.12.2026 YouTube answered 416 requests, nearly all of them searches,
 * and refused the first two videos. So a rest from videos does not stop the searches. Refused so many times in a row,
 * they are left alone too.
 */
const SEARCH_REFUSALS_TO_REST = 2;
/** A restart of the dispatcher must not cut the rest short. */
const REST_FILE = process.env.XDAO_YOUTUBE_REST_FILE || join(tmpdir(), 'xdao-youtube-rest.txt');

/**
 * Since 18.12.2026 YouTube has given this server no video without a signed-in account, so none is asked for until the
 * operator puts in the cookies of one (cookies.ts). Searches go on. YOUTUBE_DOWNLOADS=on in .env asks without them.
 */
export const videosOff = () => process.env.YOUTUBE_DOWNLOADS?.trim().toLowerCase() !== 'on' && !hasCookies();

export class YouTubeRests extends Error {
  constructor(off = videosOff()) {
    super(off ? 'YouTube не отдаёт ролики серверу без входа в аккаунт. Загрузите cookies YouTube во вкладке «Видео», один раз.' : 'YouTube сейчас не отдаёт ролики этому серверу. Панель подождёт от четверти часа до двух, потом попробуйте ещё раз.');
  }
}

/** What YouTube answers to an address it has had enough of, "too many requests" among it. Trouble with one video (age, members only) sounds different. */
export const refusedHere = (message: string) => /confirm you.{1,5}re not a bot|HTTP Error 429/i.test(message);

/** How YouTube treats this server: it gives videos, it is left alone for a while, or a rest is over and not one video has been given since. */
export function youtubeState(now = Date.now()): { state: 'works' | 'rests' | 'unsure' | 'off'; until: number | null } {
  if (videosOff()) return { state: 'off', until: null };
  try {
    const [until, length] = readFileSync(REST_FILE, 'utf8').split(' ').map(Number);
    return until! > now ? { state: 'rests', until: until! } : { state: length! > 0 ? 'unsure' : 'works', until: null };
  } catch {
    return { state: 'works', until: null };
  }
}

/** For the panel's server, which is another program: until when YouTube is left alone, or null. With videos switched off there is nothing to wait for. */
export function youtubeRestUntil(now = Date.now()): number | null {
  if (videosOff()) return null;
  try {
    const until = Number(readFileSync(REST_FILE, 'utf8').split(' ')[0]);
    return until > now ? until : null;
  } catch {
    return null;
  }
}

export class Gate {
  private line: Promise<unknown> = Promise.resolve();
  private lastAt = -Infinity;
  private restUntil = 0;
  private searchRestUntil = 0;
  private searchRefusals = 0;
  private answers: boolean[] = [];
  private slow = 1;
  /** The length of the last rest, until an answer comes that is not a refusal. */
  private lastRestMs = 0;
  /** Requests since the last rest and when the first of them began: how much YouTube bears is read from the log. */
  private asked = 0;
  private askedSince = 0;

  constructor(
    private readonly gapMs: number,
    private readonly now: () => number = Date.now,
    private readonly file: string | null = null,
    /** Videos are not asked for at all, see videosOff. */
    private readonly off: () => boolean = () => false,
  ) {
    if (!file) return;
    try {
      const [until, length, search] = readFileSync(file, 'utf8').split(' ').map(Number);
      if (search! > now() && search! <= now() + LONGEST_REST_MS) this.searchRestUntil = search!;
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
    return this.off() || this.now() < this.restUntil;
  }

  /** Searches were refused too: YouTube is asked nothing at all. */
  searchResting(): boolean {
    return this.now() < this.searchRestUntil;
  }

  /** It had to rest, and not one video has been given since. */
  refusing(): boolean {
    return this.off() || this.lastRestMs > 0;
  }

  /**
   * Waits for its turn, then runs one request. Throws YouTubeRests instead while YouTube is left alone.
   * YouTube answers searches even when it gives no videos: a good answer to one (`isSearch`) proves nothing,
   * and a search is made also while the videos rest, until searches are refused themselves.
   */
  async through<T extends { stderr: string }>(request: () => Promise<T>, isSearch = false): Promise<T> {
    const turn = this.line.then(async () => {
      if (isSearch ? this.searchResting() : this.resting()) throw new YouTubeRests(!isSearch && this.off());
      const wait = this.lastAt + this.gapMs * (isSearch ? 1 : this.slow) - this.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastAt = this.now();
    });
    this.line = turn.catch(() => undefined);
    await turn;
    if (this.asked++ === 0) this.askedSince = this.now();
    const answer = await request();
    const refused = refusedHere(answer.stderr);
    if (isSearch) this.noteSearch(refused);
    if (refused || !isSearch) this.note(refused);
    return answer;
  }

  private noteSearch(refused: boolean): void {
    this.searchRefusals = refused ? this.searchRefusals + 1 : 0;
    if (this.searchRefusals < SEARCH_REFUSALS_TO_REST || this.searchResting()) return;
    this.searchRefusals = 0;
    this.searchRestUntil = this.now() + LONGEST_REST_MS;
    this.write();
    console.error(`${new Date(this.now()).toISOString()} [клипы] YouTube отказывает и в поиске, перерыв ${LONGEST_REST_MS / 60_000} минут`);
  }

  private note(refused: boolean): void {
    // Requests begun before the rest still answer during it: they must not make it longer.
    if (this.resting()) return;
    this.slow = refused ? Math.min(this.slow * 2, SLOWEST) : Math.max(this.slow * 0.9, 1);
    this.answers = [...this.answers, refused].slice(-LAST_ANSWERS);
    if (!refused && this.lastRestMs > 0) {
      this.lastRestMs = 0;
      this.write();
    }
    if (this.answers.filter(Boolean).length < (this.lastRestMs > 0 ? REFUSALS_AFTER_REST : REFUSALS_TO_REST)) return;
    this.answers = [];
    this.lastRestMs = this.lastRestMs > 0 ? Math.min(this.lastRestMs * 2, LONGEST_REST_MS) : REST_MS;
    this.restUntil = this.now() + this.lastRestMs;
    this.write();
    const minutes = Math.max(1, Math.round((this.now() - this.askedSince) / 60_000));
    console.error(`${new Date(this.now()).toISOString()} [клипы] YouTube отказывает этому серверу, перерыв ${this.lastRestMs / 60_000} минут; до отказа прошло запросов ${this.asked} за ${minutes} мин`);
    this.asked = 0;
  }

  private write(): void {
    try {
      if (this.file) writeFileSync(this.file, `${this.restUntil} ${this.lastRestMs} ${this.searchRestUntil}`);
    } catch {
      // The rest is kept in memory anyway.
    }
  }
}

export const youtube = new Gate(GAP_MS, Date.now, REST_FILE, videosOff);

/** A video YouTube refused to give is left alone for this long: asked for again at once, it is refused again, and that is how the rests began. */
const ASK_AGAIN_MS = 60 * 60_000;
/** Refused this many times, each an hour after the other, it is a video that does not open here. */
const REFUSALS_OF_ONE = 3;
const FORGET_REFUSAL_MS = 24 * 3_600_000;

/** Remembers which videos YouTube did not give to this server. Kept in memory: a restart only means one more try. */
export class RefusedVideos {
  private readonly known = new Map<string, { at: number; times: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** What is known of the video; after a day nothing: YouTube's mood of yesterday says little about today. */
  private of(youtubeId: string): { at: number; times: number } | undefined {
    const v = this.known.get(youtubeId);
    if (v && this.now() - v.at >= FORGET_REFUSAL_MS) this.known.delete(youtubeId);
    return this.known.get(youtubeId);
  }

  /** True while the video should not be asked for. */
  waits(youtubeId: string): boolean {
    const v = this.of(youtubeId);
    return v !== undefined && v.times < REFUSALS_OF_ONE && this.now() - v.at < ASK_AGAIN_MS;
  }

  /** One more refusal. True when it was one too many: the video is given up on. */
  refused(youtubeId: string): boolean {
    const v = this.of(youtubeId);
    // Two heroes that opened the same video at the same moment were refused once, not twice.
    if (v && v.times < REFUSALS_OF_ONE && this.now() - v.at < ASK_AGAIN_MS) return false;
    const times = (v?.times ?? 0) + 1;
    this.known.set(youtubeId, { at: this.now(), times });
    return times >= REFUSALS_OF_ONE;
  }

  opened(youtubeId: string): void {
    this.known.delete(youtubeId);
  }
}

export const refusedVideos = new RefusedVideos();
