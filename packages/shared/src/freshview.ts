/**
 * How the "new" tab is looked at: by the topic of the post, in the order of time or of views, cut into hours so that
 * it is seen when what came. Hours are of the time zone given, the browser's own on the screen.
 */
import { orderCards } from './feed';
import type { CategoryTone, FreshCard } from './types';

export const FRESH_ORDER = ['received', 'posted', 'postedOld', 'views', 'tempo'] as const;
export type FreshOrder = (typeof FRESH_ORDER)[number];

/** These follow time, so the list is cut into hours; views and pace are not. */
export const freshByTime = (order: FreshOrder) => order === 'received' || order === 'posted' || order === 'postedOld';

type Row = { card: FreshCard };

/** The time an order goes by: when the panel received the post, or when it was posted. */
export const freshAt = (card: FreshCard, order: FreshOrder) => (order === 'received' ? card.receivedAt : card.postedAt);

export function freshOrdered<T extends Row>(rows: T[], order: FreshOrder, now: Date = new Date()): T[] {
  if (order === 'views' || order === 'tempo') {
    const sorted = orderCards(rows.map((r) => ({ ...r.card, row: r })), order, now);
    return sorted.map((c) => c.row);
  }
  const at = (r: T) => Date.parse(freshAt(r.card, order));
  return [...rows].sort((a, b) => (order === 'postedOld' ? at(a) - at(b) : at(b) - at(a)));
}

/** The slug of posts that have no topic yet. */
export const NO_TOPIC = '-';

export interface FreshTopic {
  slug: string;
  name: string;
  tone: CategoryTone | null;
  count: number;
}

/** The topics the posts are about, the most frequent first; posts without one at the end. */
export function freshTopics(cards: FreshCard[]): FreshTopic[] {
  const byTopic = new Map<string, FreshTopic>();
  for (const c of cards) {
    const slug = c.category?.slug ?? NO_TOPIC;
    const known = byTopic.get(slug) ?? { slug, name: c.category?.name ?? 'без темы', tone: c.category?.tone ?? null, count: 0 };
    known.count += 1;
    byTopic.set(slug, known);
  }
  return [...byTopic.values()].sort((a, b) => Number(a.slug === NO_TOPIC) - Number(b.slug === NO_TOPIC) || b.count - a.count || a.name.localeCompare(b.name));
}

export const freshOfTopic = (card: FreshCard, topic: string | null) => topic === null || (card.category?.slug ?? NO_TOPIC) === topic;

/** The day and the hour a moment falls on in the time zone: "2026-12-21 17". */
function hourOf(at: Date, timeZone: string): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }).formatToParts(at);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return { day: `${p('year')}-${p('month')}-${p('day')}`, hour: Number(p('hour')) % 24 };
}

const two = (n: number) => String(n).padStart(2, '0');

export interface HourGroup<T> {
  key: string;
  /** "сегодня, 17:00–18:00", "вчера, 23:00–00:00", "19.12, 09:00–10:00". */
  label: string;
  rows: T[];
}

/** The rows in the order they come, cut where the hour changes. */
export function hourGroups<T>(rows: T[], at: (row: T) => string, now: Date, timeZone: string): HourGroup<T>[] {
  const today = hourOf(now, timeZone).day;
  const yesterday = hourOf(new Date(now.getTime() - 24 * 3_600_000), timeZone).day;
  const groups: HourGroup<T>[] = [];
  for (const row of rows) {
    const { day, hour } = hourOf(new Date(at(row)), timeZone);
    const key = `${day} ${two(hour)}`;
    const last = groups.at(-1);
    if (last?.key === key) {
      last.rows.push(row);
      continue;
    }
    const dayWord = day === today ? 'сегодня' : day === yesterday ? 'вчера' : `${day.slice(8, 10)}.${day.slice(5, 7)}`;
    groups.push({ key, label: `${dayWord}, ${two(hour)}:00–${two((hour + 1) % 24)}:00`, rows: [row] });
  }
  return groups;
}
