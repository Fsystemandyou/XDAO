import { countWord, type FeedResponse } from '@xdao/shared';
import type { PostsView } from './Posts';

interface Props {
  feed: FeedResponse;
  /** Hits that crossed the threshold since the operator last said "seen". */
  fresh: number;
  withoutThread: number;
  onFresh: () => void;
  onSeen: () => void;
  onWithoutThread: () => void;
  /** Opens the list in the "Посты" section where this is done. */
  onPosts: (list: PostsView) => void;
}

/** What waits for the operator, each line leading to where it is done. Lines with nothing to do are not shown. */
export function Todo({ feed, fresh, withoutThread, onFresh, onSeen, onWithoutThread, onPosts }: Props) {
  const { ready, toCheck, noClip, toWrite } = feed.todo;
  const items = [
    { n: fresh, label: countWord(fresh, ['новый залёт', 'новых залёта', 'новых залётов']), go: onFresh, hot: true },
    { n: ready, label: countWord(ready, ['пост готов к публикации', 'поста готовы к публикации', 'постов готовы к публикации']), go: () => onPosts('ready'), hot: false },
    { n: toCheck, label: countWord(toCheck, ['пост с клипом ждёт сверки фактов', 'поста с клипом ждут сверки фактов', 'постов с клипом ждут сверки фактов']), go: () => onPosts('check'), hot: false },
    { n: toWrite, label: countWord(toWrite, ['герой с клипом ждёт текста', 'героя с клипом ждут текста', 'героев с клипом ждут текста']), go: () => onPosts('write'), hot: false },
    { n: noClip, label: countWord(noClip, ['пост без клипа', 'поста без клипа', 'постов без клипа']), go: () => onPosts('noclip'), hot: false },
    { n: withoutThread, label: countWord(withoutThread, ['залёт без нити', 'залёта без нити', 'залётов без нити']), go: onWithoutThread, hot: false },
  ].filter((i) => i.n > 0);

  return (
    <section className="todo" aria-label="Что сделать">
      <div className="todo-head">
        <h2 className="foot-label">Что сделать</h2>
        {fresh > 0 && (
          <button type="button" className="link-btn" onClick={onSeen}>
            Новые залёты просмотрел
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="story-note">Всё разобрано.</p>
      ) : (
        <div className="todo-items">
          {items.map((i) => (
            <button key={i.label} type="button" className={i.hot ? 'todo-item is-hot' : 'todo-item'} onClick={i.go}>
              <b>{i.n}</b>
              <span>{i.label}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
