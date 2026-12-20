/**
 * The team's own collector of posts (a separate program on the same server), seen and switched from the panel.
 * Its answers are read here field by field: whatever else it sends, its account keys above all, goes no further.
 */

export const PARSER_MODES = [
  { id: 'full', name: 'Всё подряд', hint: 'аккаунты, поиск, тренды, похожие и конкуренты' },
  { id: 'accounts', name: 'Аккаунты', hint: 'только ленты аккаунтов из списка' },
  { id: 'search', name: 'Поиск', hint: 'только поисковые запросы' },
  { id: 'trends', name: 'Тренды', hint: 'только запросы по трендам' },
  { id: 'similar', name: 'Похожие', hint: 'аккаунты, похожие на те, что в списке' },
  { id: 'competitors', name: 'Конкуренты', hint: 'только аккаунты конкурентов' },
] as const;
export type ParserMode = (typeof PARSER_MODES)[number]['id'];
export const parserModeName = (mode: string | null): string => PARSER_MODES.find((m) => m.id === (mode ?? 'full'))?.name ?? String(mode);

export const PARSER_HOURS = [1, 2, 3, 4, 6, 8, 12, 24] as const;

export interface ParserAccount {
  name: string;
  /** Posts taken since the parser knows the account; null while it has not been read. */
  total: number | null;
  fresh: number | null;
  /** Readings in a row that brought nothing. */
  empty: number;
  lastAt: string | null;
}

export interface ParserState {
  /** Why it cannot be reached or asked, in Russian; null when it answers. */
  problem: string | null;
  running: { mode: string; startedAt: string | null; done: number; total: number; current: string | null; etaS: number | null; resting: boolean } | null;
  last: { mode: string; status: 'done' | 'stopped' | 'error'; finishedAt: string | null } | null;
  auto: { mode: string; everyH: number; nextAt: string | null } | null;
  accounts: ParserAccount[];
  log: string[];
  /** Minutes since it last wrote anything, while it is running: after ten it is most likely stuck. */
  silentMin: number | null;
  /** Its own accounts in X, without their keys: how much of the day's allowance is spent. */
  keys: { n: number; used: number; limit: number; works: boolean }[];
  runs: { mode: string; status: 'done' | 'stopped' | 'error'; startedAt: string | null; finishedAt: string | null }[];
  groups: string[];
}

export const PARSER_STUCK_MIN = 10;

/** Null in the answer of the server: no parser is named in its settings, and the panel does not speak of one. */
export type ParserResponse = { parser: ParserState | null };

type Row = Record<string, unknown>;
const row = (v: unknown): Row => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Row) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const word = (v: unknown, max = 80): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** The parser writes the server's own clock without a zone: "2026-12-20 10:47:05". It runs on the same machine. */
export function parserTime(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(v.trim()) : null;
  const at = m ? new Date(`${m[1]}T${m[2]}`) : null;
  return at && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
}

/** A name of an X account from "@name", "name" or a link to the profile. */
export function parserHandle(raw: string): string | null {
  const text = raw.trim().replace(/^(https?:\/\/)?(www\.)?(x|twitter)\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(text) ? text : null;
}

/** Keys of accounts and their tails ("...ab12cd") never reach the page. */
export const maskKeys = (line: string): string => line.replace(/\b[0-9a-f]{20,}\b/gi, '•••').replace(/\.\.\.[0-9a-f]{4,12}\b/gi, '•••');

const LOG_LINES = 60;
const ended = (s: unknown) => (s === 'done' ? 'done' : s === 'stopped' ? 'stopped' : 'error');

export function readParser(answers: { status: unknown; progress: unknown; accounts: unknown; stats: unknown; logs: unknown; keys?: unknown; groups?: unknown }, now = Date.now()): ParserState {
  const status = row(answers.status);
  // A run that was stopped leaves its count behind: until the new one writes its own, there is none.
  const counted = row(answers.progress);
  const began = parserTime(row(status.running).started);
  const progress = began && (parserTime(counted.started) ?? began) < began ? {} : counted;
  const job1 = status.running ? row(status.running) : null;
  const lines = list(row(answers.logs).lines).filter((l): l is string => typeof l === 'string');
  const spoke = parserTime([...lines].reverse().map((l) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.exec(l)?.[0]).find(Boolean));
  const job = row(list(status.last_jobs)[0]);
  const auto = status.auto ? row(status.auto) : null;
  const stats = new Map(list(row(answers.stats).accounts).map((a) => [String(row(a).name).toLowerCase(), row(a)]));
  return {
    problem: null,
    running: job1 && {
      mode: word(job1.mode) ?? 'full',
      startedAt: parserTime(job1.started),
      done: count(progress.done) ?? 0,
      total: count(progress.total) ?? 0,
      current: word(progress.current),
      etaS: count(progress.eta_sec),
      resting: progress.cooldown === true,
    },
    last: job.status ? { mode: word(job.mode) ?? 'full', status: ended(job.status), finishedAt: parserTime(job.finished) } : null,
    auto: auto && { mode: word(auto.mode) ?? 'full', everyH: Math.round((Number(auto.interval) || 0) / 360) / 10, nextAt: parserTime(auto.next_run_at) },
    accounts: list(answers.accounts).flatMap((a) => {
      const name = typeof a === 'string' ? parserHandle(a) : null;
      if (!name) return [];
      const s = stats.get(name.toLowerCase());
      return [{ name, total: s ? count(s.total) : null, fresh: s ? count(s.new) : null, empty: s ? (count(s.streak) ?? 0) : 0, lastAt: s ? parserTime(s.last) : null }];
    }),
    silentMin: job1 && spoke ? Math.max(0, Math.floor((now - Date.parse(spoke)) / 60_000)) : null,
    keys: list(row(answers.keys).tokens).map((k, i) => ({ n: i + 1, used: count(row(k).daily_requests) ?? 0, limit: count(row(k).daily_limit) ?? 0, works: row(k).status === 'active' })),
    runs: list(status.last_jobs).map(row).map((j) => ({ mode: word(j.mode) ?? 'full', status: ended(j.status), startedAt: parserTime(j.started), finishedAt: parserTime(j.finished) })),
    groups: Object.keys(row(answers.groups)),
    log: lines.slice(-LOG_LINES).map((l) => maskKeys(l).slice(0, 300)),
  };
}

export const noParser = (problem: string): ParserState => ({ problem, running: null, last: null, auto: null, accounts: [], log: [], silentMin: null, keys: [], runs: [], groups: [] });

/* ---------- the rest of the parser's own panel ---------- */

export interface ParserPosts {
  posts: { account: string; text: string; url: string | null; views: number; likes: number; at: string | null }[];
  total: number;
  page: number;
  pages: number;
}

/** A link only to a post in X: whatever else stands there is not made into one. */
const postLink = (v: unknown): string | null => (typeof v === 'string' && /^https:\/\/(x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status\/\d+$/.test(v) ? v : null);

export function readParserPosts(raw: unknown): ParserPosts {
  const d = row(raw);
  return {
    posts: list(d.posts).map(row).map((p) => {
      const at = typeof p.date === 'string' ? Date.parse(p.date) : NaN;
      return { account: word(p.account, 15) ?? '', text: word(p.text, 300) ?? '', url: postLink(p.url), views: count(Number(p.views)) ?? 0, likes: count(Number(p.likes)) ?? 0, at: Number.isNaN(at) ? null : new Date(at).toISOString() };
    }),
    total: count(d.total) ?? 0,
    page: count(d.page) ?? 1,
    pages: count(d.pages) ?? 0,
  };
}

export interface ParserGroup {
  name: string;
  accounts: string[];
  /** Read by itself every so many hours. */
  everyH: number | null;
  /** The schedule is set, but the parser was started anew since and has forgotten to keep it. */
  asleep: boolean;
}

export interface ParserSettings {
  searches: string[];
  trends: string[];
  competitors: string[];
  words: string[];
  watchWords: boolean;
  hours: [number, number];
  keepDays: number;
  onlyNew: boolean;
  adaptive: boolean;
}

export interface ParserMore {
  groups: ParserGroup[];
  settings: ParserSettings;
  alerts: { account: string; words: string[]; text: string; at: string | null }[];
  days: { date: string; posts: number }[];
  files: { name: string; kind: string; posts: number; kb: number; at: string | null }[];
  filesTotal: number;
  copies: { name: string; mb: number; at: string | null }[];
  health: { upS: number; memoryMb: number; dataMb: number } | null;
  delivered: { waiting: number; done: number; bad: number } | null;
}

const words = (v: unknown, max = 100): string[] => list(v).flatMap((w) => word(w, max) ?? []);
/** A minute without seconds, as the parser writes the times of files. */
const minute = (v: unknown) => parserTime(typeof v === 'string' ? `${v}:00` : v);
const FILES_SHOWN = 100;

/** `config`: its whole settings, with the keys of the accounts among them. Only what is named here is taken. */
export function readParserMore(a: { config: unknown; schedules: unknown; alerts: unknown; days: unknown; files: unknown; copies: unknown; health: unknown; delivery: unknown }): ParserMore {
  const c = row(a.config);
  const smart = row(c.smart);
  const hours = list(smart.active_hours).map(Number);
  const plans = row(row(a.schedules).schedules);
  const awake = row(row(a.schedules).running);
  const health = row(a.health);
  const d = row(a.delivery);
  const files = list(a.files).map(row);
  return {
    groups: Object.entries(row(c.groups)).map(([name, accounts]) => {
      const plan = name in plans ? row(plans[name]) : null;
      return { name, accounts: words(accounts, 15), everyH: plan ? Math.round((Number(plan.interval) || 0) / 360) / 10 : null, asleep: plan !== null && !(name in awake) };
    }),
    settings: {
      searches: list(c.search_queries).flatMap((q) => word(row(q).query, 200) ?? []),
      trends: words(c.trend_queries),
      competitors: words(c.competitor_accounts, 16),
      words: words(row(c.alerts).keywords),
      watchWords: row(c.alerts).enabled === true,
      hours: [hours[0] ?? 0, hours[1] ?? 24],
      keepDays: count(c.data_retention_days) ?? 30,
      onlyNew: smart.only_new_tweets !== false,
      adaptive: smart.adaptive_limit !== false,
    },
    alerts: list(row(a.alerts).alerts).map(row).slice(-50).reverse().map((x) => ({ account: word(x.account, 15) ?? '', words: words(x.keywords), text: word(x.text, 200) ?? '', at: parserTime(x.time) })),
    days: list(row(a.days).days).map(row).flatMap((x) => (typeof x.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? [{ date: x.date, posts: count(x.count) ?? 0 }] : [])),
    files: files.slice().sort((x, y) => String(y.modified).localeCompare(String(x.modified))).slice(0, FILES_SHOWN).map((f) => ({ name: word(f.file, 120) ?? '', kind: word(f.category, 30) ?? '', posts: count(f.count) ?? 0, kb: Number(f.size_kb) || 0, at: minute(f.modified) })),
    filesTotal: files.length,
    copies: list(a.copies).map(row).map((x) => ({ name: word(x.name, 120) ?? '', mb: Number(x.size_mb) || 0, at: minute(x.date) })),
    health: 'uptime_sec' in health ? { upS: count(health.uptime_sec) ?? 0, memoryMb: Number(health.memory_mb) || 0, dataMb: Number(health.data_size_mb) || 0 } : null,
    delivered: 'done' in d ? { waiting: count(d.inbox) ?? 0, done: count(d.done) ?? 0, bad: count(d.bad) ?? 0 } : null,
  };
}

/** The queries the operator has typed, in the parser's own form. What it kept beside a query (how many posts, the language) stays. */
export function searchesFor(typed: string[], config: unknown): Record<string, unknown>[] {
  const known = new Map(list(row(config).search_queries).map(row).map((q) => [q.query, q]));
  return typed.map((query) => known.get(query) ?? { query, limit: 100 });
}

/** Lines of a text box: trimmed, each once, the empty ones dropped. */
export const parserLines = (text: string): string[] => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];
