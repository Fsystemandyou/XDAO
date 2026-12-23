import { agoLabel, alreadyPosted, compactNumber, countWord, isClipJob, POSTS_ORDER, postsOf, postsOrdered, postsThreads, postsTopics, publishQueue, topicGrows, type PostDraft, type PostsOrder, type PostsResponse } from '@xdao/shared';
import { useCallback, useEffect, useState } from 'react';
import { askAllChecks, askAllWrites, askCheck, fetchPosts, isDemo, setHidden, setPosted, stopQueue } from './api';
import { ComposeLink, clipUrl, HeroDetail, posterUrl, useCopy } from './Threads';
import { searchOnX } from './links';
import { go } from './route';
import { isMoving, isOpen, StylePicker, useAsk, useNewest, useRefresh, WriteBox } from './Writing';
import { Loading } from './Logo';
import { opensCard } from './motion';
import { CardClip } from './CardClip';
import { Publish } from './Publish';
import { Shoot, YouTubeLine } from './Shoot';
import { FiltersButton, type InForce } from './Fold';
import { useKept } from './kept';
import { PostedCover, postedWord } from './Posted';
import { gainLabel, gainShare, Metrics, spanLabel, Steps, tempoLabel, type Numbers } from './Metrics';

/** The lists of the section in the order of work; each has its own address, #/posts/<id>. */
const VIEWS = [
  { id: 'today', label: 'выложить сегодня' },
  { id: 'write', label: 'написать' },
  { id: 'check', label: 'сверить' },
  { id: 'record', label: 'снять клипы' },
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
  record: 'Снимать нечего: у героев либо есть клип, либо ссылки на ролики ещё не собраны.',
  noclip: 'У всех постов есть клип.',
  ready: 'Полностью готовых постов нет: нужны клип и сверка фактов без замечаний.',
  today: 'Выложить пока нечего: нет постов, где готовы и клип, и текст, и сверка без замечаний.',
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

/** Whose numbers these are and how old: one line, never two. */
function NumbersCap({ label, url, author, measuredAt }: { label: string; url: string; author: string; measuredAt: string | null }) {
  return (
    <p className="metrics-cap">
      <span>
        {label}{' '}
        <a href={url} target="_blank" rel="noreferrer">
          @{author}
        </a>
      </span>
      <span>{measuredAt ? `замер ${agoLabel(measuredAt)}` : 'ещё не читался'}</span>
    </p>
  );
}

/** How the published post is doing, and under it the topic it grew from; for a draft, the topic alone. */
function PostNumbers({ post }: { post: PostDraft }) {
  const { own, topic } = post;
  if (!own && !topic) return null;
  return (
    <div className="numbers">
      {own && (
        <>
          <NumbersCap label="ваш пост" url={own.url} author={own.author} measuredAt={own.measuredAt} />
          <Metrics n={own} />
        </>
      )}
      {topic && (
        <>
          <NumbersCap label="тема" url={topic.url} author={topic.author} measuredAt={topic.measuredAt} />
          {own ? (
            <p className="metrics-line">
              {compactNumber(topic.views)} · {tempoLabel(topic)}/ч · {gainLabel(topic)} {topic.gain && spanLabel(topic.gain.hours)}
            </p>
          ) : (
            <Metrics n={topic} />
          )}
        </>
      )}
    </div>
  );
}

/** "Already on X" in one line: the thing to know before posting. */
export function Warning({ post }: { post: PostDraft }) {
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
      {posted && post.own?.found && <span className="fact fact-quiet" title="Панель нашла этот текст среди постов ваших аккаунтов. Если это не он, смените ссылку или верните пост в черновики.">пост в X найден сам</span>}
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
  const { hero } = post;
  const { copied, copy } = useCopy(hero.postText ?? '');
  const file = hero.clip?.file;

  return (
    <article className="card post-card" onClick={opensCard(onOpen)}>
      {/* In the list of what is out everything is out: there the cover would say nothing. */}
      {hero.postedAt === null && <PostedCover posted={alreadyPosted(hero)} id={`hero-${hero.id}`} candidateId={hero.id} onChange={onChange} />}
      <div className="post-top">
        <p className="row-meta">
          {hero.postedAt ? `запощено ${agoLabel(hero.postedAt)}` : agoLabel(post.createdAt)} · нить {post.threadId}
        </p>
        {(hero.postText || post.hidden) && <HideButton post={post} busy={busy} onHidden={onHidden} className="quiet-btn" />}
      </div>
      <h2>
        <button type="button" className="post-name" title={hero.name} onClick={onOpen}>
          {hero.name}
        </button>
      </h2>
      {!isDemo && file?.state === 'ready' ? (
        <CardClip className="post-video" src={clipUrl(hero)} poster={posterUrl(hero)} seconds={file.durationS} />
      ) : (
        <p className="post-video is-none">{hero.clip ? 'файл клипа не готов' : 'без клипа'}</p>
      )}
      <PostNumbers post={post} />
      <Steps c={hero} />
      <p className={hero.postText ? 'post post-lines' : 'post'}>{hero.postText ?? hero.story}</p>
      <div className="facts">
        <Warning post={post} />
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
        {/* Full width when the buttons above stand in pairs, otherwise beside the last of them. */}
        <button type="button" className={Boolean(hero.postText) === (file?.state === 'ready') ? 'btn is-wide' : 'btn'} onClick={onOpen}>
          Открыть
        </button>
      </div>
      {copied === 'failed' && <p className="run-note is-error">Браузер не дал скопировать. Откройте пост и выделите текст вручную.</p>}
    </article>
  );
}

/** The numbers a list row shows: of the published post once it is read, of the topic until then. */
const rowNumbers = (p: PostDraft): Numbers | null => (p.own && p.own.views !== null ? p.own : p.topic);

/** The number the order goes by, as the card and the row show it. */
const numberBy = (p: PostDraft, by: 'views' | 'tempo' | 'gain'): number | null => {
  const n = rowNumbers(p);
  return by === 'views' ? (n?.views ?? null) : by === 'tempo' ? (n?.tempoPerHour ?? null) : (n?.gain?.views ?? null);
};
type Sort = 'views' | 'tempo' | 'gain';

const ORDER_LABEL: Record<PostsOrder, string> = {
  work: 'обычный порядок',
  new: 'свежие',
  views: 'по просмотрам',
  tempo: 'по темпу',
  gain: 'по росту за сутки',
};

/** A post in one line: thirty of them fit a screen, and the numbers stand in columns to compare. */
function PostRow({ post, onOpen }: { post: PostDraft; onOpen: () => void }) {
  const { hero, topic } = post;
  const n = rowNumbers(post);
  const own = n !== null && n === post.own;
  const [broken, setBroken] = useState(false);
  const out = hero.postedAt === null ? alreadyPosted(hero) : null;
  return (
    <li className={out ? 'row is-link prow is-out' : 'row is-link prow'} onClick={opensCard(onOpen)}>
      <span className="prow-shot" aria-hidden="true">
        {!isDemo && hero.clip?.file.state === 'ready' && !broken && <img src={posterUrl(hero)} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />}
      </span>
      <div className="prow-who">
        <button type="button" className="post-name" onClick={onOpen}>
          {hero.name}
        </button>
        <p className="row-meta">
          {out && <span className="fact fact-alert">{postedWord(out)}</span>} нить {post.threadId} · {hero.postedAt ? `запощено ${agoLabel(hero.postedAt)}` : agoLabel(post.createdAt)}
          {topic && <> · {own ? 'ваш пост' : `тема @${topic.author}`}</>}
        </p>
      </div>
      <span className="prow-num is-main" data-label="просмотры">
        {n?.views == null ? '—' : compactNumber(n.views)}
      </span>
      <span className={n?.tempoPerHour === 0 ? 'prow-num is-still' : 'prow-num'} data-label="темп">
        {n ? tempoLabel(n) : '—'}
        {n?.tempoPerHour != null && <small>/ч</small>}
      </span>
      <span className="prow-num" data-label="рост">
        {n ? gainLabel(n) : '—'}
        {n && gainShare(n) && <small>{gainShare(n)}</small>}
      </span>
      <Steps c={hero} />
    </li>
  );
}

function PostList({ posts, sort, onSort, onOpen }: { posts: PostDraft[]; sort: PostsOrder; onSort: (s: PostsOrder) => void; onOpen: (p: PostDraft) => void }) {
  const head = (id: Sort, label: string, title: string) => (
    <button type="button" className={sort === id ? 'prow-sort is-on' : 'prow-sort'} title={title} aria-pressed={sort === id} onClick={() => onSort(sort === id ? 'work' : id)}>
      {label} {sort === id && '↓'}
    </button>
  );
  return (
    <ul className="rows plist">
      <li className="prow prow-head">
        <span />
        <span>герой</span>
        {head('views', 'просмотры', 'Сверху те, у кого больше просмотров. Ещё одно нажатие вернёт обычный порядок.')}
        {head('tempo', 'темп', 'Сверху те, что набирают быстрее. Ещё одно нажатие вернёт обычный порядок.')}
        {head('gain', 'рост', 'Рост просмотров за последние сутки замеров. Сверху те, что выросли сильнее. Ещё одно нажатие вернёт обычный порядок.')}
        <span>готовность</span>
      </li>
      {posts.map((p) => (
        <PostRow key={p.hero.id} post={p} onOpen={() => onOpen(p)} />
      ))}
    </ul>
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

/** Cards drawn at once: each has a picture and a row of buttons. */
const PAGE = 16;
/** Rows are light: several pages of cards fit one screen. */
const LIST_PAGE = 60;
/** The lists that are looked through, not worked in: a line per post serves them better than a card. */
const LISTED = new Set<PostsView>(['drafts', 'posted', 'hidden']);

/** Ready posts of all threads in one place: drafts to publish and what is already published. */
export function Posts({ open, view: viewInAddress }: { open: number | null; view: PostsView | null }) {
  const [posts, setPosts] = useState<PostDraft[] | null>(null);
  const [toWrite, setToWrite] = useState<PostDraft[]>([]);
  const [toRecord, setToRecord] = useState<PostDraft[]>([]);
  const [youtube, setYoutube] = useState<PostsResponse['youtube'] | null>(null);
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
  const [layout, setLayout] = useKept('posts-layout', 'list');
  const [orderKept, setOrder] = useKept('posts-order', 'work');
  const order = POSTS_ORDER.find((o) => o === orderKept) ?? 'work';
  const [topic, setTopic] = useState<string | null>(null);
  const [thread, setThread] = useState<number | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const asList = LISTED.has(view) && layout === 'list';

  const newest = useNewest();
  const load = useCallback(
    () => {
      const stillNewest = newest();
      return fetchPosts()
        .then((p) => {
          if (!stillNewest()) return;
          setPosts(p.posts);
          setToWrite(p.toWrite);
          setToRecord(p.toRecord);
          setYoutube(p.youtube);
          setMinViews(p.minViews);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить посты.'));
    },
    [newest],
  );
  useEffect(() => void load(), [load]);
  useRefresh(load, [...(posts ?? []), ...toWrite, ...toRecord].some((p) => isMoving(p.hero)));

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
  const lists: Record<PostsView, PostDraft[]> = { today: [...queue.ready, ...queue.still], write: toWrite, check: [], record: toRecord.filter((p) => !isOpen(p.hero)), noclip: [], ready: [], drafts: [], posted: [], hidden: [] };
  for (const p of posts ?? []) {
    const { hero } = p;
    if (hero.postedAt !== null) lists.posted.push(p);
    else if (p.hidden) lists.hidden.push(p);
    else {
      lists.drafts.push(p);
      lists[hero.clip?.file.state !== 'ready' ? 'noclip' : hero.checked && hero.remarks.length === 0 ? 'ready' : 'check'].push(p);
    }
  }
  const picked = (p: PostDraft) => postsOf(p, { topic, thread }) && (!query.trim() || matches(p, query.trim()));
  const found = postsOrdered(lists[view].filter(picked), order, numberBy);
  const narrowed = topic !== null || thread !== null || query.trim() !== '';
  const almost = postsOrdered(queue.almost.filter(picked), order, numberBy);
  const topics = postsTopics(lists[view]);
  const threads = postsThreads(lists[view]);
  const inForce: InForce[] = [
    ...(topic !== null ? [{ label: topics.find((t) => t.slug === topic)?.name ?? 'тема', off: () => setTopic(null) }] : []),
    ...(thread !== null ? [{ label: `нить ${thread}`, off: () => setThread(null) }] : []),
    ...(order !== 'work' ? [{ label: ORDER_LABEL[order], off: () => setOrder('work') }] : []),
  ];
  const page = asList ? LIST_PAGE : PAGE;
  const shown = found.slice(0, asList ? Math.max(limit, LIST_PAGE) : limit);
  const step = (by: 1 | -1) => {
    const at = found.findIndex((p) => p.hero.id === open);
    if (at >= 0) go(['posts', found[(at + by + found.length) % found.length]!.hero.id], { replace: true });
  };
  const current = open === null ? null : ([...(posts ?? []), ...toWrite, ...toRecord].find((p) => p.hero.id === open) ?? null);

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
          marks={<Marks post={current} busy={busy === current.hero.id} onPosted={(posted, url) => mark(current.hero.id, () => setPosted(current.hero.id, posted, url))} />}
          aside={<HideButton className="quiet-btn" post={current} busy={busy === current.hero.id} onHidden={(hidden) => void mark(current.hero.id, () => setHidden(current.hero.id, hidden))} />}
          numbers={
            <div className="post-numbers">
              <PostNumbers post={current} />
              <Steps c={current.hero} names />
            </div>
          }
          extra={
            <span className="links-label">
              {current.hero.postedAt ? `запощено ${agoLabel(current.hero.postedAt)}` : current.hero.postText ? 'черновик' : 'текста ещё нет'} · нить {current.threadId}
              {current.plot && ` · ${current.plot}`}
            </span>
          }
        />
      )}

      {posts && !current && (
        <>
          {open !== null && (
            <p className="run-note" role="status">
              Поста с номером {open} здесь нет: возможно, он скрыт или старше тех, что показаны. Ниже весь список.
            </p>
          )}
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
            {LISTED.has(view) && (
              <button type="button" className="quiet-btn layout-switch" onClick={() => setLayout(asList ? 'cards' : 'list')}>
                {asList ? 'показать карточками' : 'показать списком'}
              </button>
            )}
            <input className="find" type="search" value={query} placeholder="Найти по имени, тексту или сюжету" aria-label="Найти пост" onChange={(e) => setQuery(e.target.value)} />
            <FiltersButton open={filtersOpen} onToggle={() => setFiltersOpen(!filtersOpen)} controls="posts-filters" inForce={inForce} />
          </div>
          <div id="posts-filters" hidden={!filtersOpen}>
            <div className="filters" role="group" aria-label="Темы">
              <button type="button" className={topic === null ? 'chip is-on' : 'chip'} aria-pressed={topic === null} onClick={() => setTopic(null)}>
                все темы <b>{lists[view].length}</b>
              </button>
              {topics.map((t) => (
                <button
                  key={t.slug}
                  type="button"
                  className={`chip${t.tone ? ` tone-${t.tone}` : ''}${topic === t.slug ? ' is-on' : ''}`}
                  aria-pressed={topic === t.slug}
                  onClick={() => setTopic(topic === t.slug ? null : t.slug)}
                >
                  {t.name} <b>{t.count}</b>
                </button>
              ))}
              {topic !== null && !topics.some((t) => t.slug === topic) && (
                <button type="button" className="chip is-on" aria-pressed onClick={() => setTopic(null)}>
                  выбранная тема <b>0</b>
                </button>
              )}
            </div>
            {(threads.length > 1 || thread !== null) && (
              <div className="filters" role="group" aria-label="Нити">
                <button type="button" className={thread === null ? 'chip is-on' : 'chip'} aria-pressed={thread === null} onClick={() => setThread(null)}>
                  все нити <b>{threads.length}</b>
                </button>
                {threads.map((t) => (
                  <button key={t.id} type="button" className={thread === t.id ? 'chip is-on' : 'chip'} aria-pressed={thread === t.id} onClick={() => setThread(thread === t.id ? null : t.id)}>
                    нить {t.id} <b>{t.count}</b>
                  </button>
                ))}
                {thread !== null && !threads.some((t) => t.id === thread) && (
                  <button type="button" className="chip is-on" aria-pressed onClick={() => setThread(null)}>
                    нить {thread} <b>0</b>
                  </button>
                )}
              </div>
            )}
            <div className="filters" role="group" aria-label="Порядок">
              {POSTS_ORDER.map((o) => (
                <button key={o} type="button" className={order === o ? 'chip is-on' : 'chip'} aria-pressed={order === o} onClick={() => setOrder(o)}>
                  {ORDER_LABEL[o]}
                </button>
              ))}
            </div>
          </div>
          {(view === 'record' || view === 'noclip') && youtube && <YouTubeLine youtube={youtube} toRecord={lists.record.length} />}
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
          {view === 'today' && found.length > 0 ? (
            <Publish posts={found} grows={(p) => topicGrows(p.topic, minViews, new Date())} busy={busy !== null} onOpen={(id) => go(['posts', id])} onHide={(id) => void mark(id, () => setHidden(id, true))} onPosted={(id, url) => mark(id, () => setPosted(id, true, url))} />
          ) : view === 'record' && found.length > 0 ? (
            <Shoot posts={found} onChange={() => void load()} onOpen={(id) => go(['posts', id])} onHide={(id) => void mark(id, () => setHidden(id, true))} />
          ) : shown.length > 0 && asList ? (
            <PostList posts={shown} sort={order} onSort={setOrder} onOpen={(p) => go(['posts', p.hero.id])} />
          ) : shown.length > 0 ? (
            <div className="grid">{shown.map((p) => card(p, view === 'check' && !p.hero.checked))}</div>
          ) : view === 'today' && !narrowed && queue.almost.length > 0 ? (
            <p className="empty">Полностью готовых постов сейчас нет. Ближайшие ниже.</p>
          ) : (
            <p className="empty">{narrowed && lists[view].length > 0 ? (query.trim() && topic === null && thread === null ? 'По этим словам ничего не нашлось.' : 'Под эти фильтры ничего не попало.') : EMPTY[view]}</p>
          )}
          {view === 'today' && almost.length > 0 && (
            <>
              <h2 className="queue-title">Остался один шаг</h2>
              <p className="story-note queue-note">Тема растёт, клип готов, но факты не сверены или в сверке есть замечания.</p>
              <div className="grid">{almost.map((p) => card(p, !p.hero.checked))}</div>
            </>
          )}
          {view !== 'record' && found.length > shown.length && (
            <button type="button" className="btn more-btn" onClick={() => setLimit(shown.length + page)}>
              Показать ещё {Math.min(page, found.length - shown.length)}
            </button>
          )}
        </>
      )}
    </main>
  );
}
