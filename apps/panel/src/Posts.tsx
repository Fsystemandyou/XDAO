import { agoLabel, compactNumber, publishQueue, type PostDraft } from '@xdao/shared';
import { useCallback, useEffect, useState } from 'react';
import { askCheck, fetchPosts, isDemo, setHidden, setPosted } from './api';
import { clipUrl, HeroDetail, useCopy } from './Threads';
import { go } from './route';
import { isOpen, StylePicker, useRefresh } from './Writing';

type View = 'today' | 'drafts' | 'posted' | 'hidden';

const EMPTY: Record<View, string> = {
  today: 'Сегодня предложить нечего: нет постов с клипом, у которых тема ещё растёт. Остальные лежат в черновиках.',
  drafts: 'Черновиков нет. Откройте нить и нажмите «Написать» у героя, пост появится здесь.',
  posted: 'Пока ничего не отмечено. Нажмите «Запостил» на черновике, который выложили в X.',
  hidden: 'Убранных постов нет.',
};

/** Every word of the request is somewhere in the name, the text, the story or the plot. */
function matches(p: PostDraft, query: string): boolean {
  const text = `${p.hero.name} ${p.hero.postText ?? ''} ${p.hero.story} ${p.plot ?? ''} нить ${p.threadId}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

interface ItemProps {
  post: PostDraft;
  busy: boolean;
  onOpen: () => void;
  onPosted: (posted: boolean) => void;
  onHidden: (hidden: boolean) => void;
  /** Set where a fact check is the one thing missing. */
  onCheck?: () => void;
}

/** "Already on X" in one line: the thing to know before posting. */
function Warning({ post }: { post: PostDraft }) {
  const same = post.hero.xCheck.posts.filter((p) => p.sameStory === true).length;
  if (post.hero.xCheck.state === 'found') return <span className="fact fact-alert">в X уже постили: {same}</span>;
  if (post.hero.xCheck.state === 'clear') return <span className="fact fact-ours">в X не нашли</span>;
  return <span className="fact fact-quiet">в X ещё не проверено</span>;
}

function Marks({ post, busy, onPosted, onHidden }: Omit<ItemProps, 'onOpen' | 'onCheck'>) {
  const posted = post.hero.postedAt !== null;
  return (
    <>
      {!post.hidden && (
        <button type="button" className="btn" disabled={busy} onClick={() => onPosted(!posted)}>
          {posted ? 'Вернуть в черновики' : 'Запостил'}
        </button>
      )}
      {!posted && (
        <button type="button" className="btn" disabled={busy} title={post.hidden ? undefined : 'Пост не удаляется: его можно вернуть из «убранных».'} onClick={() => onHidden(!post.hidden)}>
          {post.hidden ? 'Вернуть' : 'Убрать'}
        </button>
      )}
    </>
  );
}

function PostCard({ post, busy, onOpen, onPosted, onHidden, onCheck }: ItemProps) {
  const { hero, topic } = post;
  const { copied, copy } = useCopy();
  const file = hero.clip?.file;

  return (
    <article className="card post-card">
      <p className="row-meta">
        {hero.postedAt ? `запощено ${agoLabel(hero.postedAt)}` : `черновик · ${agoLabel(post.createdAt)}`} · нить {post.threadId}
      </p>
      <h2>{hero.name}</h2>
      {topic?.tempoPerHour != null && (
        <p className="row-meta">
          тема: <a href={topic.url} target="_blank" rel="noreferrer">@{topic.author}</a> · {compactNumber(topic.views)} · +{compactNumber(topic.tempoPerHour)}/ч · замер {agoLabel(topic.measuredAt)}
        </p>
      )}
      {!isDemo && file?.state === 'ready' ? (
        // The fragment makes the browser show a frame from inside the clip instead of a black box.
        <video className="post-video" src={`${clipUrl(hero)}#t=0.5`} controls preload="metadata" />
      ) : (
        <p className="post-video is-none">{hero.clip ? 'файл клипа не готов' : 'без клипа'}</p>
      )}
      <p className="post post-lines">{hero.postText}</p>
      <div className="facts">
        <Warning post={post} />
        {hero.remarks.length > 0 && <span className="fact fact-warn">есть замечания: {hero.remarks.length}</span>}
        {!hero.checked && <span className="fact fact-warn">не сверено с фактами</span>}
        {isOpen(hero) && <span className="fact">идёт правка</span>}
      </div>
      <div className="post-buttons">
        <button type="button" className="btn btn-solid" disabled={!hero.postText} onClick={() => hero.postText && copy(hero.postText)}>
          {copied === 'yes' ? 'Скопировано' : 'Скопировать'}
        </button>
        {!isDemo && file?.state === 'ready' && (
          <a className="btn" href={`${clipUrl(hero)}&download=1`} download>
            Скачать клип
          </a>
        )}
        {onCheck && (
          <button type="button" className="btn" disabled={busy} title="Одна проверка, тратит подписку Claude." onClick={onCheck}>
            Сверить факты
          </button>
        )}
        <button type="button" className="btn" onClick={onOpen}>
          Открыть
        </button>
        <Marks post={post} busy={busy} onPosted={onPosted} onHidden={onHidden} />
      </div>
      {copied === 'failed' && <p className="run-note is-error">Браузер не дал скопировать. Откройте пост и выделите текст вручную.</p>}
    </article>
  );
}

/** Cards drawn at once: each has a video, and the browser asks for all of them. */
const PAGE = 16;

/** Ready posts of all threads in one place: drafts to publish and what is already published. */
export function Posts({ open }: { open: number | null }) {
  const [posts, setPosts] = useState<PostDraft[] | null>(null);
  const [minViews, setMinViews] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [view, setView] = useState<View>('today');
  const [busy, setBusy] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);

  const load = useCallback(
    () =>
      fetchPosts()
        .then((p) => {
          setPosts(p.posts);
          setMinViews(p.minViews);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить посты.')),
    [],
  );
  useEffect(() => void load(), [load]);
  useRefresh(() => void load(), posts?.some((p) => isOpen(p.hero)) ?? false);

  const mark = async (id: number, save: () => Promise<string | null>) => {
    setBusy(id);
    setActionError(null);
    try {
      setActionError(await save());
      await load();
    } catch {
      setActionError('Сервер панели не отвечает, отметка не сохранена.');
    } finally {
      setBusy(null);
    }
  };

  const queue = publishQueue(posts ?? [], minViews, new Date());
  const lists: Record<View, PostDraft[]> = { today: queue.ready, drafts: [], posted: [], hidden: [] };
  for (const p of posts ?? []) lists[p.hero.postedAt !== null ? 'posted' : p.hidden ? 'hidden' : 'drafts'].push(p);
  const found = query.trim() ? lists[view].filter((p) => matches(p, query.trim())) : lists[view];
  const shown = found.slice(0, limit);
  const step = (by: 1 | -1) => {
    const at = found.findIndex((p) => p.hero.id === open);
    if (at >= 0) go(['posts', found[(at + by + found.length) % found.length]!.hero.id], { replace: true });
  };
  const current = open === null ? null : (posts?.find((p) => p.hero.id === open) ?? null);

  const card = (p: PostDraft, toCheck = false) => (
    <PostCard
      key={p.hero.id}
      post={p}
      busy={busy === p.hero.id}
      onOpen={() => go(['posts', p.hero.id])}
      onPosted={(posted) => void mark(p.hero.id, () => setPosted(p.hero.id, posted))}
      onHidden={(hidden) => void mark(p.hero.id, () => setHidden(p.hero.id, hidden))}
      onCheck={toCheck ? () => void mark(p.hero.id, () => askCheck(p.hero.id)) : undefined}
    />
  );

  return (
    <main className="page">
      <div className="title-row">
        <h1>Посты</h1>
        {posts && <p className="title-count">посты, написанные по героям всех нитей</p>}
      </div>

      {error && (
        <div className="notice notice-error" role="alert">
          <span>Посты не загрузились. {error}</span>
          <button type="button" className="btn" onClick={() => void load()}>
            Загрузить снова
          </button>
        </div>
      )}
      {actionError && <p className="run-note is-error">{actionError}</p>}
      {!posts && !error && <p className="empty">Загружаю посты…</p>}

      {current && (
        <HeroDetail
          key={current.hero.id}
          c={current.hero}
          back="Ко всем постам"
          onBack={() => go(['posts'])}
          onChange={() => void load()}
          onStep={found.length > 1 && found.some((p) => p.hero.id === current.hero.id) ? step : undefined}
          extra={
            <>
              <Marks
                post={current}
                busy={busy === current.hero.id}
                onPosted={(posted) => void mark(current.hero.id, () => setPosted(current.hero.id, posted))}
                onHidden={(hidden) => void mark(current.hero.id, () => setHidden(current.hero.id, hidden))}
              />
              <span className="links-label">
                {current.hero.postedAt ? `запощено ${agoLabel(current.hero.postedAt)}` : 'черновик'} · нить {current.threadId}
                {current.plot && ` · ${current.plot}`}
              </span>
            </>
          }
        />
      )}

      {posts && !current && (
        <>
          <StylePicker />
          <div className="views" role="tablist" aria-label="Какие посты показать">
            {(['today', 'drafts', 'posted', 'hidden'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                className={view === v ? 'chip is-on' : 'chip'}
                onClick={() => {
                  setView(v);
                  setLimit(PAGE);
                }}
              >
                {v === 'today' ? 'сегодня' : v === 'drafts' ? 'черновики' : v === 'posted' ? 'запощенные' : 'убранные'} <b>{lists[v].length}</b>
              </button>
            ))}
            <input className="find" type="search" value={query} placeholder="Найти по имени, тексту или сюжету" aria-label="Найти пост" onChange={(e) => setQuery(e.target.value)} />
          </div>
          {view === 'today' && !query.trim() && found.length > 0 && <p className="story-note queue-note">Факты сверены, клип готов, тема ещё растёт. Сверху та, что растёт быстрее.</p>}
          {shown.length > 0 ? (
            <div className="grid">{shown.map((p) => card(p))}</div>
          ) : view === 'today' && !query.trim() && queue.almost.length > 0 ? (
            <p className="empty">Полностью готовых постов по растущим темам сейчас нет. Ближайшие ниже.</p>
          ) : (
            <p className="empty">{query.trim() && lists[view].length > 0 ? 'По этим словам ничего не нашлось.' : EMPTY[view]}</p>
          )}
          {view === 'today' && !query.trim() && queue.almost.length > 0 && (
            <>
              <h2 className="queue-title">Остался один шаг</h2>
              <p className="story-note queue-note">Тема растёт, клип готов, но факты не сверены или в сверке есть замечания.</p>
              <div className="grid">{queue.almost.map((p) => card(p, !p.hero.checked))}</div>
            </>
          )}
          {found.length > shown.length && (
            <button type="button" className="btn more-btn" onClick={() => setLimit(limit + PAGE)}>
              Показать ещё {Math.min(PAGE, found.length - shown.length)}
            </button>
          )}
        </>
      )}
    </main>
  );
}
