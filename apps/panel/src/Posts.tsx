import { agoLabel, compactNumber, countWord, isClipJob, publishQueue, type PostDraft } from '@xdao/shared';
import { useCallback, useEffect, useState } from 'react';
import { askAllChecks, askAllWrites, askCheck, fetchPosts, isDemo, setHidden, setPosted, stopQueue } from './api';
import { ComposeLink, clipUrl, HeroDetail, useCopy } from './Threads';
import { searchOnX } from './links';
import { go } from './route';
import { isOpen, StylePicker, useAsk, useRefresh, WriteBox } from './Writing';
import { Loading } from './Logo';

/** The lists of the section in the order of work; each has its own address, #/posts/<id>. */
const VIEWS = [
  { id: 'today', label: 'сегодня' },
  { id: 'write', label: 'написать' },
  { id: 'check', label: 'сверить' },
  { id: 'noclip', label: 'без клипа' },
  { id: 'ready', label: 'готовы' },
  { id: 'drafts', label: 'все черновики' },
  { id: 'posted', label: 'запощенные' },
  { id: 'hidden', label: 'убранные' },
] as const;
export type PostsView = (typeof VIEWS)[number]['id'];

export const postsViewOf = (part: string | undefined): PostsView | null => VIEWS.find((v) => v.id === part)?.id ?? null;

const EMPTY: Record<PostsView, string> = {
  write: 'У всех героев с клипом текст уже есть.',
  check: 'Все посты с клипом сверены с фактами.',
  noclip: 'У всех постов есть клип.',
  ready: 'Полностью готовых постов нет: нужны клип и сверка фактов без замечаний.',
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
  /** What the server refused, or null. */
  onPosted: (posted: boolean, url?: string) => Promise<string | null>;
  onHidden: (hidden: boolean) => void;
  /** Set where a fact check is the one thing missing. */
  onCheck?: () => void;
}

/** How the published post is doing. */
function Own({ post }: { post: PostDraft }) {
  const { own } = post;
  if (!own) return null;
  return (
    <p className="row-meta">
      <a href={own.url} target="_blank" rel="noreferrer">
        ваш пост
      </a>
      {own.views === null ? ': просмотры скоро прочитаются' : `: ${compactNumber(own.views)} просмотров${own.tempoPerHour ? ` · +${compactNumber(own.tempoPerHour)}/ч` : ''} · замер ${agoLabel(own.measuredAt!)}`}
    </p>
  );
}

/** "Already on X" in one line: the thing to know before posting. */
function Warning({ post }: { post: PostDraft }) {
  const same = post.hero.xCheck.posts.filter((p) => p.sameStory === true).length;
  if (post.hero.xCheck.state === 'found') return <span className="fact fact-alert">в X уже постили: {same}</span>;
  if (post.hero.xCheck.state === 'clear') return <span className="fact fact-ours">в X не нашли</span>;
  return (
    <a className="fact fact-quiet" href={searchOnX(post.hero.name)} target="_blank" rel="noreferrer" title="Сама панель в X не ищет. Откроется поиск X по имени героя: посмотрите, не писали ли уже об этом.">
      поискать в X ↗
    </a>
  );
}

/** Puts a draft away and back. */
function HideButton({ post, busy, onHidden, className }: Pick<ItemProps, 'post' | 'busy' | 'onHidden'> & { className: string }) {
  if (post.hero.postedAt !== null) return null;
  return (
    <button type="button" className={className} disabled={busy} title={post.hidden ? undefined : 'Пост не удаляется: его можно вернуть из «убранных».'} onClick={() => onHidden(!post.hidden)}>
      {post.hidden ? 'Вернуть' : 'Убрать'}
    </button>
  );
}

function Marks({ post, busy, onPosted }: Pick<ItemProps, 'post' | 'busy' | 'onPosted'>) {
  const posted = post.hero.postedAt !== null;
  const [link, setLink] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (link !== null) {
    const send = async () => {
      const refused = await onPosted(true, link.trim());
      setProblem(refused);
      if (!refused) setLink(null);
    };
    return (
      <form
        className="posted-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input autoFocus value={link} placeholder="Ссылка на ваш пост в X" aria-label="Ссылка на ваш пост в X" spellCheck={false} onChange={(e) => setLink(e.target.value)} />
        <button type="submit" className="btn btn-solid" disabled={busy || (posted && !link.trim())}>
          {link.trim() ? 'Сохранить' : 'Без ссылки'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setLink(null);
            setProblem(null);
          }}
        >
          Отмена
        </button>
        {problem ? <p className="run-note is-error">{problem}</p> : <p className="story-note">По ссылке панель сама будет смотреть, сколько пост набрал.</p>}
      </form>
    );
  }
  return (
    <>
      {posted && (
        <button type="button" className="btn" disabled={busy} onClick={() => setLink(post.own?.url ?? '')}>
          {post.own ? 'Сменить ссылку' : 'Дать ссылку'}
        </button>
      )}
      {!post.hidden && (
        <button type="button" className="btn" disabled={busy} onClick={() => (posted ? void onPosted(false) : setLink(''))}>
          {posted ? 'Вернуть в черновики' : 'Запостил'}
        </button>
      )}
    </>
  );
}

function PostCard({ post, busy, onOpen, onPosted, onHidden, onCheck, onChange }: ItemProps & { onChange: () => void }) {
  const { hero, topic } = post;
  const { copied, copy } = useCopy();
  const file = hero.clip?.file;

  return (
    <article className="card post-card">
      <div className="post-top">
        <p className="row-meta">
          {hero.postedAt ? `запощено ${agoLabel(hero.postedAt)}` : agoLabel(post.createdAt)} · нить {post.threadId}
        </p>
        {hero.postText && <HideButton post={post} busy={busy} onHidden={onHidden} className="quiet-btn" />}
      </div>
      <h2>
        <button type="button" className="post-name" onClick={onOpen}>
          {hero.name}
        </button>
      </h2>
      <Own post={post} />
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
      <p className={hero.postText ? 'post post-lines' : 'post'}>{hero.postText ?? hero.story}</p>
      <button type="button" className="quiet-btn post-more" onClick={onOpen}>
        {hero.postText ? 'Весь текст и правка →' : 'Подробнее о герое →'}
      </button>
      <div className="facts">
        <Warning post={post} />
        {hero.remarks.length > 0 && <span className="fact fact-warn">есть замечания: {hero.remarks.length}</span>}
        {hero.postText && !hero.checked && <span className="fact fact-warn">не сверено с фактами</span>}
        {hero.postText && isOpen(hero) && <span className="fact">{hero.job!.kind === 'check' ? (hero.job!.state === 'queued' ? 'ждёт сверки' : 'сверяется') : 'идёт работа'}</span>}
      </div>
      {!hero.postText && <WriteBox c={hero} onChange={onChange} onOpenPost={onOpen} />}
      <div className="post-buttons">
        {onCheck && (
          <button type="button" className="btn btn-solid is-wide" disabled={busy} title="Одна проверка, тратит подписку Claude." onClick={onCheck}>
            Сверить факты
          </button>
        )}
        {hero.postText && (
          <button type="button" className={onCheck ? 'btn' : 'btn btn-solid'} onClick={() => copy(hero.postText!)}>
            {copied === 'yes' ? 'Скопировано' : 'Скопировать'}
          </button>
        )}
        {!isDemo && file?.state === 'ready' && (
          <a className="btn" href={`${clipUrl(hero)}&download=1`} download>
            Скачать клип
          </a>
        )}
        {hero.postText && !hero.postedAt && <ComposeLink text={hero.postText} />}
        {hero.postText && <Marks post={post} busy={busy} onPosted={onPosted} />}
      </div>
      {copied === 'failed' && <p className="run-note is-error">Браузер не дал скопировать. Откройте пост и выделите текст вручную.</p>}
    </article>
  );
}

/** One button for the whole list. It spends the subscription, so the number is said beforehand, and what has not begun can be taken back. */
function Batch({ posts, ready, label, going, note, send, onChange }: { posts: PostDraft[]; ready: (p: PostDraft) => boolean; label: string; going: string; note: string; send: () => Promise<string | null>; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const open = posts.filter((p) => isOpen(p.hero) && !isClipJob(p.hero.job!.kind));
  const queued = open.filter((p) => p.hero.job!.state === 'queued').length;
  const why = open.find((p) => p.hero.job!.state === 'queued' && p.hero.job!.error)?.hero.job!.error;
  const n = posts.filter((p) => ready(p) && !isOpen(p.hero)).length;
  if (n === 0 && open.length === 0) return problem ? <p className="run-note is-error">{problem}</p> : null;
  return (
    <div className="all-clips">
      {n > 0 && (
        <button type="button" className="btn btn-solid" disabled={busy} onClick={() => void ask(send)}>
          {label}: {n}
        </button>
      )}
      {queued > 0 && (
        <button type="button" className="btn" disabled={busy} title="Начатые работы дойдут до конца." onClick={() => void ask(stopQueue)}>
          Остановить очередь
        </button>
      )}
      <span className="story-note">
        {open.length > 0 && `${going}: ${open.length - queued}, в очереди: ${queued}. `}
        {why && `${why} `}
        {n > 0 && note}
      </span>
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/** Cards drawn at once: each has a video, and the browser asks for all of them. */
const PAGE = 16;

/** Ready posts of all threads in one place: drafts to publish and what is already published. */
export function Posts({ open, view: viewInAddress }: { open: number | null; view: PostsView | null }) {
  const [posts, setPosts] = useState<PostDraft[] | null>(null);
  const [toWrite, setToWrite] = useState<PostDraft[]>([]);
  const [minViews, setMinViews] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // With a post open the address names the post: the list it was opened from is remembered.
  const [lastView, setLastView] = useState<PostsView>(viewInAddress ?? 'today');
  const view = viewInAddress ?? (open === null ? 'today' : lastView);
  useEffect(() => setLastView(view), [view]);
  const toList = () => go(view === 'today' ? ['posts'] : ['posts', view]);
  const [busy, setBusy] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);

  const load = useCallback(
    () =>
      fetchPosts()
        .then((p) => {
          setPosts(p.posts);
          setToWrite(p.toWrite);
          setMinViews(p.minViews);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить посты.')),
    [],
  );
  useEffect(() => void load(), [load]);
  useRefresh(() => void load(), [...(posts ?? []), ...toWrite].some((p) => isOpen(p.hero)));

  const mark = async (id: number, save: () => Promise<string | null>): Promise<string | null> => {
    setBusy(id);
    setActionError(null);
    try {
      const refused = await save();
      setActionError(refused);
      await load();
      return refused;
    } catch {
      setActionError('Сервер панели не отвечает, отметка не сохранена.');
      return 'Сервер панели не отвечает, отметка не сохранена.';
    } finally {
      setBusy(null);
    }
  };

  const queue = publishQueue(posts ?? [], minViews, new Date());
  const lists: Record<PostsView, PostDraft[]> = { today: queue.ready, write: toWrite, check: [], noclip: [], ready: [], drafts: [], posted: [], hidden: [] };
  for (const p of posts ?? []) {
    const { hero } = p;
    if (hero.postedAt !== null) lists.posted.push(p);
    else if (p.hidden) lists.hidden.push(p);
    else {
      lists.drafts.push(p);
      lists[hero.clip?.file.state !== 'ready' ? 'noclip' : hero.checked && hero.remarks.length === 0 ? 'ready' : 'check'].push(p);
    }
  }
  const found = query.trim() ? lists[view].filter((p) => matches(p, query.trim())) : lists[view];
  const shown = found.slice(0, limit);
  const step = (by: 1 | -1) => {
    const at = found.findIndex((p) => p.hero.id === open);
    if (at >= 0) go(['posts', found[(at + by + found.length) % found.length]!.hero.id], { replace: true });
  };
  const current = open === null ? null : ([...(posts ?? []), ...toWrite].find((p) => p.hero.id === open) ?? null);

  const card = (p: PostDraft, toCheck = false) => (
    <PostCard
      key={p.hero.id}
      post={p}
      busy={busy === p.hero.id}
      onOpen={() => go(['posts', p.hero.id])}
      onChange={() => void load()}
      onPosted={(posted, url) => mark(p.hero.id, () => setPosted(p.hero.id, posted, url))}
      onHidden={(hidden) => void mark(p.hero.id, () => setHidden(p.hero.id, hidden))}
      onCheck={toCheck ? () => void mark(p.hero.id, () => askCheck(p.hero.id)) : undefined}
    />
  );

  return (
    <main className="page">
      <div className="title-row">
        <h1>Посты</h1>
        {posts && <p className="title-count">{lists.drafts.length} {countWord(lists.drafts.length, ['черновик', 'черновика', 'черновиков'])}, запощено <b>{lists.posted.length}</b></p>}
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
      {!posts && !error && <Loading text="Загружаю посты…" />}

      {current && (
        <HeroDetail
          key={current.hero.id}
          c={current.hero}
          back={`К списку «${VIEWS.find((v) => v.id === view)!.label}»`}
          onBack={toList}
          onChange={() => void load()}
          onStep={found.length > 1 && found.some((p) => p.hero.id === current.hero.id) ? step : undefined}
          extra={
            <>
              {/* Without a text there is nothing to publish or put away: such a hero would be in no list at all. */}
              {current.hero.postText && (
                <>
                  <Marks post={current} busy={busy === current.hero.id} onPosted={(posted, url) => mark(current.hero.id, () => setPosted(current.hero.id, posted, url))} />
                  <HideButton className="btn" post={current} busy={busy === current.hero.id} onHidden={(hidden) => void mark(current.hero.id, () => setHidden(current.hero.id, hidden))} />
                </>
              )}
              <span className="links-label">
                {current.hero.postedAt ? `запощено ${agoLabel(current.hero.postedAt)}` : current.hero.postText ? 'черновик' : 'текста ещё нет'} · нить {current.threadId}
                {current.plot && ` · ${current.plot}`}
              </span>
            </>
          }
        />
      )}

      {posts && !current && (
        <>
          <div className="views" role="tablist" aria-label="Какие посты показать">
            {VIEWS.filter((v) => v.id !== 'hidden' || lists.hidden.length > 0 || view === 'hidden').map((v) => (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-selected={view === v.id}
                className={view === v.id ? 'chip is-on' : 'chip'}
                onClick={() => {
                  go(v.id === 'today' ? ['posts'] : ['posts', v.id], { stay: true });
                  setLimit(PAGE);
                }}
              >
                {v.label} <b>{lists[v.id].length}</b>
              </button>
            ))}
            <input className="find" type="search" value={query} placeholder="Найти по имени, тексту или сюжету" aria-label="Найти пост" onChange={(e) => setQuery(e.target.value)} />
          </div>
          {view === 'write' && <StylePicker />}
          {view === 'write' && (
            <Batch
              posts={lists.write}
              ready={(p) => !p.hero.elsewhere.some((o) => o.text || o.posted)}
              label="Написать всем"
              going="Пишется"
              note="В выбранном стиле, по два сразу, это тратит подписку Claude. Герои, о которых уже есть текст в другой нити, пропускаются."
              send={askAllWrites}
              onChange={() => void load()}
            />
          )}
          {view === 'check' && (
            <Batch
              posts={lists.check}
              ready={(p) => !p.hero.checked}
              label="Сверить все"
              going="Сверяется"
              note="По два сразу, это тратит подписку Claude. Посты без замечаний сами перейдут в «готовы»."
              send={askAllChecks}
              onChange={() => void load()}
            />
          )}
          {view === 'today' && !query.trim() && found.length > 0 && <p className="story-note queue-note">Факты сверены, клип готов, тема ещё растёт. Сверху та, что растёт быстрее.</p>}
          {shown.length > 0 ? (
            <div className="grid">{shown.map((p) => card(p, view === 'check' && !p.hero.checked))}</div>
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
