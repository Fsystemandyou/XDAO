import { isStale } from './feed';
import type { PostDraft, PostTopic } from './types';

/** A topic grows while its source post gains at least this share of the niche's threshold every hour. */
const GROWING_SHARE = 0.01;
const QUEUE_SIZE = 5;
/** Two posts on one plot in a day are enough. */
const PER_THREAD = 2;

/** Is the post that the thread was started from still gaining views? An old count does not say so. */
export function topicGrows(topic: PostTopic | null, minViews: number, now: Date): boolean {
  return topic !== null && topic.tempoPerHour !== null && !isStale(topic.measuredAt, now) && topic.tempoPerHour >= minViews * GROWING_SHARE;
}

export interface PublishQueue {
  /** Checked against the facts without a remark, with a clip, on a growing topic. The best first. */
  ready: PostDraft[];
  /** The same, but the facts are not checked yet or the check left remarks. */
  almost: PostDraft[];
  /**
   * Everything else that is as ready: the topic does not grow any more, or the first list is full. The newest first.
   * Never cut: a post that fell off the list while somebody publishes it would give its place, and the mark, to another.
   */
  still: PostDraft[];
}

/** What to publish today: the faster the topic grows the higher, and what is already on X goes last. */
export function publishQueue(posts: PostDraft[], minViews: number, now: Date): PublishQueue {
  const whole = posts.filter((p) => {
    const { hero } = p;
    const busy = hero.job !== null && hero.job.state !== 'error';
    return hero.postedAt === null && !p.hidden && !!hero.postText && hero.clip?.file.state === 'ready' && !busy;
  });
  const onX = (p: PostDraft) => Number(p.hero.xCheck.state === 'found');
  const fit = whole
    .filter((p) => topicGrows(p.topic, minViews, now))
    .sort((a, b) => onX(a) - onX(b) || b.topic!.tempoPerHour! - a.topic!.tempoPerHour!);

  const take = (list: PostDraft[]) => {
    const perThread = new Map<number, number>();
    return list
      .filter((p) => {
        const n = (perThread.get(p.threadId) ?? 0) + 1;
        perThread.set(p.threadId, n);
        return n <= PER_THREAD;
      })
      .slice(0, QUEUE_SIZE);
  };
  const clean = (p: PostDraft) => p.hero.checked && p.hero.remarks.length === 0;
  const ready = take(fit.filter(clean));
  const still = whole.filter((p) => clean(p) && !ready.includes(p)).sort((a, b) => onX(a) - onX(b) || b.createdAt.localeCompare(a.createdAt));
  return { ready, almost: take(fit.filter((p) => !clean(p))), still };
}
