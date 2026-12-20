import { countWord, fineNumber, type Rising, type RisingPost } from '@xdao/shared';
import { useState } from 'react';
import { createThread } from './api';
import { timesLabel } from './Ours';
import { go } from './route';

const age = (hours: number) => (hours < 1 ? `${Math.max(1, Math.round(hours * 60))} мин` : `${String(hours < 10 ? hours : Math.round(hours)).replace('.', ',')} ч`);

export const risingLine = (r: Rising): string =>
  r.by === 'pace'
    ? `За ${age(r.hours)} набрал ${fineNumber(r.views)}, это ${timesLabel(r.times)} к обычному для такого возраста. Сейчас около ${fineNumber(r.perHour)} в час.`
    : `Уже за ${age(r.hours)} набрал ${fineNumber(r.views)}, это ${timesLabel(r.times)} к тому, что ваш пост обычно набирает за всё время. Сейчас около ${fineNumber(r.perHour)} в час.`;

/** What to do while it is hot: the heroes the thread still has, or a new thread from this very post. */
function Continue({ item }: { item: RisingPost }) {
  const { post } = item;
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (post.from && post.from.left > 0) {
    const { threadId, left, written } = post.from;
    return (
      <>
        <button type="button" className="btn btn-solid" onClick={() => go(['threads', threadId])}>
          Продолжить нить {threadId}
        </button>
        <span className="row-meta">
          в ней ещё {left} {countWord(left, ['герой', 'героя', 'героев'])}
          {written > 0 ? `, с текстом ${written}` : ', тексты ещё не написаны'}
        </span>
      </>
    );
  }
  const start = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await createThread({ mode: 'similar_plot', postId: post.postId });
      if (res.threads[0]) go(['threads', res.threads[0].id]);
      else setNote(res.rejected[0]?.reason ?? 'Нить не создана.');
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Нить не создана.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="btn btn-solid" disabled={busy} onClick={() => void start()}>
        {busy ? 'Ставлю в очередь…' : 'Найти похожих героев'}
      </button>
      <span className={note ? 'run-note is-error' : 'row-meta'}>{note ?? 'новая нить от этого поста'}</span>
    </>
  );
}

/** Our posts that are taking off now. Nothing at all when there are none. */
export function RisingPosts({ posts }: { posts: RisingPost[] }) {
  if (posts.length === 0) return null;
  return (
    <section className="rising" aria-label="Ваши посты, которые разгоняются">
      <h2 className="foot-label">{posts.length === 1 ? 'Ваш пост разгоняется' : 'Ваши посты разгоняются'}</h2>
      <ul>
        {posts.map((item) => (
          <li key={item.post.postId}>
            <button type="button" className="rising-what" onClick={() => go(['ours', item.accountId, item.post.postId])}>
              <b>{timesLabel(item.post.rising!.times)}</b>
              <span>
                <span className="orow-text">{item.post.text || 'Пост без текста'}</span>
                <span className="row-meta">
                  @{item.handle} · {risingLine(item.post.rising!)}
                </span>
              </span>
            </button>
            <div className="rising-do">
              <Continue item={item} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
