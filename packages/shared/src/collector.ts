/**
 * What the outside collector is doing, judged only by the files it hands over: the panel does not
 * run it and sees nothing of its inside.
 */

import type { NicheMark } from './accountniche';
import { agoLabel, countWord } from './format';
import { fineNumber } from './ours';

/** One received file, as much of it as is needed here. */
export interface Delivery {
  name: string;
  receivedAt: string;
  broken: string | null;
  posts: number;
  created: number | null;
  measured: number | null;
  filtered: number;
  filteredOld: number | null;
}

/** Files put together. */
export interface DeliverySum {
  files: number;
  broken: number;
  posts: number;
  /** Posts the panel saw for the first time and took. */
  created: number;
  /** Posts known before, with fresh numbers. */
  remeasured: number;
  /** New posts not taken. */
  filtered: number;
  /** Of them too old, and with too few views. Null while some of the files came before this was counted. */
  old: number | null;
  few: number | null;
}

export interface CollectorSource extends DeliverySum {
  source: string;
  /** What the account writes about; null for a search, or while too few of its posts are known. */
  niche: NicheMark | null;
  lastAt: string;
}

/** The last go by kind of source: searches and accounts fail for different reasons and are mended in different places. */
export interface CollectorPart extends DeliverySum {
  kind: 'search' | 'account' | 'other';
  /** 'fine' = enough of it was taken; otherwise why nearly all of it was not. 'unknown' = the reasons were not counted. */
  verdict: 'fine' | 'old' | 'few' | 'unknown';
  /** Its sources without the word "поиск", the most useless first. */
  sources: string[];
}

export interface CollectorState {
  parts: CollectorPart[];
  lastAt: string | null;
  /** Files that came one after another, up to the last one. */
  run: (DeliverySum & { from: string; to: string }) | null;
  day: DeliverySum;
  /** The last two days by source: who gave new posts first. */
  sources: CollectorSource[];
  /** The rule of the intake, to be named beside its result. */
  rule: { maxAgeDays: number; minViews: number };
}

/** A pause longer than this ends one go of the collector. */
const RUN_GAP_MS = 2 * 3_600_000;
/** It has nights and long pauses of its own: silence is trouble only after this. */
export const COLLECTOR_SILENT_HOURS = 12;
const HOUR_MS = 3_600_000;

/** "2026-12-19T21-42-28-846Z-some_name_20261219_134224_467033.json" was collected from "@some_name". */
export function sourceOf(file: string): string {
  const name = file
    .replace(/^\d{4}-\d\d-\d\dT[\d-]+Z-/, '')
    .replace(/\.json$/i, '')
    .replace(/_\d{8}_\d{6}(_\d+)?$/, '');
  if (/^trend_./i.test(name)) return `поиск: ${name.slice(6).replace(/_/g, ' ')}`;
  if (/^competitor_./i.test(name)) return `@${name.slice(11)}`;
  // A name of X is at most 15 letters, and only a file with the collector's time in it is named after one.
  return /_\d{8}_\d{6}(_\d+)?\.json$/i.test(file) && /^\w{1,15}$/.test(name) ? `@${name}` : name;
}

export function sumDeliveries(files: readonly Delivery[]): DeliverySum {
  const sum: DeliverySum = { files: files.length, broken: 0, posts: 0, created: 0, remeasured: 0, filtered: 0, old: 0, few: 0 };
  for (const f of files) {
    if (f.broken) sum.broken++;
    const created = f.created ?? 0;
    sum.posts += f.posts;
    sum.created += created;
    sum.remeasured += Math.max(0, (f.measured ?? 0) - created);
    sum.filtered += f.filtered;
    if (f.filtered > 0 && f.filteredOld === null) sum.old = sum.few = null;
    if (sum.old !== null && sum.few !== null) {
      sum.old += f.filteredOld ?? 0;
      sum.few += f.filtered - (f.filteredOld ?? 0);
    }
  }
  return sum;
}

/** From this share on, "nearly everything" was turned away. */
const WASTED = 0.8;
/** Fewer posts than this say nothing about a source. */
const ENOUGH = 30;

const wasted = (s: DeliverySum) => s.posts > 0 && s.filtered >= s.posts * WASTED;

function partsOf(run: readonly Delivery[]): CollectorPart[] {
  const kindOf = (source: string): CollectorPart['kind'] => (source.startsWith('поиск: ') ? 'search' : source.startsWith('@') ? 'account' : 'other');
  return (['search', 'account', 'other'] as const).flatMap((kind) => {
    const files = run.filter((f) => kindOf(sourceOf(f.name)) === kind);
    if (files.length === 0) return [];
    const sum = sumDeliveries(files);
    const lost = new Map<string, number>();
    for (const f of files) {
      const source = sourceOf(f.name).replace(/^поиск: /, '');
      lost.set(source, (lost.get(source) ?? 0) + f.filtered);
    }
    const verdict = !wasted(sum) ? 'fine' : sum.old === null ? 'unknown' : sum.old >= sum.filtered / 2 ? 'old' : 'few';
    return [{ ...sum, kind, verdict, sources: [...lost].sort((a, b) => b[1] - a[1]).map(([source]) => source) } satisfies CollectorPart];
  });
}

/** Young posts of an account have few views for an hour or two: that is how it should be, they come again with more. */
const inOrder = (p: CollectorPart) => p.verdict === 'fine' || (p.kind === 'account' && p.verdict === 'few');

/** The parts that bring nothing, of those big enough to judge. */
export const uselessParts = (c: CollectorState): CollectorPart[] => c.parts.filter((p) => p.posts >= ENOUGH && !inOrder(p));

export function collectorState(files: readonly Delivery[], rule: CollectorState['rule'], now = Date.now(), nicheOf: (handle: string) => NicheMark | null = () => null): CollectorState {
  const at = (f: Delivery) => Date.parse(f.receivedAt);
  const sorted = [...files].sort((a, b) => at(b) - at(a));
  const last = sorted[0];
  const run: Delivery[] = [];
  for (const f of sorted) {
    const before = run.at(-1);
    if (before && at(before) - at(f) > RUN_GAP_MS) break;
    run.push(f);
  }
  const bySource = new Map<string, Delivery[]>();
  for (const f of sorted) {
    if (now - at(f) > 48 * HOUR_MS) break;
    const source = sourceOf(f.name);
    bySource.set(source, [...(bySource.get(source) ?? []), f]);
  }
  return {
    lastAt: last?.receivedAt ?? null,
    run: last ? { ...sumDeliveries(run), from: run.at(-1)!.receivedAt, to: last.receivedAt } : null,
    day: sumDeliveries(sorted.filter((f) => now - at(f) <= 24 * HOUR_MS)),
    sources: [...bySource].map(([source, of]) => ({ source, niche: source.startsWith('@') ? nicheOf(source.slice(1)) : null, lastAt: of[0]!.receivedAt, ...sumDeliveries(of) })).sort((a, b) => b.created - a.created || b.remeasured - a.remeasured || b.posts - a.posts),
    rule,
    parts: partsOf(run),
  };
}

/** What is wrong with the collector, in the order of importance; null while all is well. */
export function collectorTrouble(c: CollectorState, now = Date.now()): 'never' | 'silent' | 'broken' | 'empty' | 'partly' | null {
  if (!c.lastAt || !c.run) return 'never';
  if (now - Date.parse(c.lastAt) > COLLECTOR_SILENT_HOURS * HOUR_MS) return 'silent';
  if (c.run.broken > 0) return 'broken';
  // Nearly everything it brought was turned away: it works, and gives nothing.
  if (c.run.posts >= ENOUGH && wasted(c.run) && !c.parts.some(inOrder)) return 'empty';
  return uselessParts(c).length > 0 ? 'partly' : null;
}

const KIND = { search: 'поиски', account: 'аккаунты', other: 'файлы без имени источника' } as const;
const COUNT: Record<CollectorPart['kind'], [string, string, string]> = { search: ['поиск', 'поиска', 'поисков'], account: ['аккаунт', 'аккаунта', 'аккаунтов'], other: ['источник', 'источника', 'источников'] };

/** "поиски приносят старое: не взято 667 из 667" */
function partLine(p: CollectorPart, rule: CollectorState['rule']): string {
  const what = { old: `приносят старое, больше ${rule.maxAgeDays} суток`, few: `приносят посты, где меньше ${fineNumber(rule.minViews)} просмотров`, unknown: 'приносят посты, которые не подходят', fine: 'в порядке' }[p.verdict];
  return `${KIND[p.kind]} ${what}: не взято ${fineNumber(p.filtered)} из ${fineNumber(p.posts)}`;
}

/** One line about the collector, with the reason and the place when something is wrong. */
export function collectorLine(c: CollectorState, now = Date.now()): string {
  switch (collectorTrouble(c, now)) {
    case 'never':
      return 'файлов ещё не было';
    case 'silent':
      return `молчит, последний файл ${agoLabel(c.lastAt!)}`;
    case 'broken':
      return `прислал файлы, которые не читаются: ${c.run!.broken}`;
    case 'empty': {
      const parts = c.parts.filter((p) => !inOrder(p));
      return parts.map((p) => partLine(p, c.rule)).join('; ');
    }
    case 'partly': {
      const good = c.parts.filter(inOrder).map((p) => KIND[p.kind]);
      return `${good.length > 0 ? `${good.join(' и ')} в порядке, а ` : ''}${uselessParts(c).map((p) => partLine(p, c.rule)).join('; ')}`;
    }
    default:
      return `последний файл ${agoLabel(c.lastAt!)}`;
  }
}

/** What to change in the collector, one line for each part that brings nothing. */
export function collectorAdvice(c: CollectorState): string[] {
  return c.parts
    .filter((p) => (p.posts >= ENOUGH || collectorTrouble(c) === 'empty') && !inOrder(p))
    .map((p) => {
      const who = `${p.sources.length} ${countWord(p.sources.length, COUNT[p.kind])} (${p.sources.join(', ')})`;
      if (p.verdict === 'old') return `${who}: выключите или берите оттуда только посты не старше ${c.rule.maxAgeDays} суток.`;
      if (p.verdict === 'few') return `${who}: присылайте эти посты, когда они наберут ${fineNumber(c.rule.minViews)} просмотров.`;
      return `${who}: почти ничего не подошло. Причины записаны в inbox\\done рядом с файлами.`;
    });
}
