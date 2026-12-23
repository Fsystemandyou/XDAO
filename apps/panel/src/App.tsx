import {
  compactNumber,
  FRESH_ORDER,
  freshAt,
  freshByTime,
  freshOfTopic,
  freshOrdered,
  freshTopics,
  groupByHero,
  hourGroups,
  hoursToHit,
  matchesQuery,
  orderCards,
  parsePostUrls,
  type FeedOrder,
  type FeedResponse,
  type FreshCard,
  type FreshOrder,
  type FreshResponse,
  type RisingPost,
} from '@xdao/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { RisingPosts } from './Rising';
import { ThreadLog } from './ThreadLog';
import { createThread, fetchFeed, fetchFresh, fetchPost, fetchRising, fetchSession, isDemo, logout, SIGNED_OUT, stopThread } from './api';
import { Login, LoginAgain } from './Login';
import { Loading, Mark, Wordmark } from './Logo';
import { Accounts } from './Accounts';
import { Guard } from './Guard';
import { AnalyticsView } from './Analytics';
import { Card, type RunState } from './Card';
import { FiltersButton, type InForce } from './Fold';
import { useKept } from './kept';
import { Ours } from './Ours';
import { PostWindow } from './PostWindow';
import { Posts, postsViewOf } from './Posts';
import { go, idOf, leave, useRoute, type Route } from './route';
import { Rules } from './Rules';
import { Threads } from './Threads';
import { Todo } from './Todo';
import { Videos } from './Videos';

type View = 'hits' | 'old' | 'new' | 'ready';

/** The feed changes on the server by itself: new hits, new measurements. */
const FEED_REFRESH_MS = 10_000;

const ORDERS: { id: FeedOrder; label: string }[] = [
  { id: 'views', label: 'по просмотрам' },
  { id: 'tempo', label: 'по темпу' },
  { id: 'new', label: 'свежие' },
];

const FRESH_LABEL: Record<FreshOrder, string> = {
  received: 'пришли последними',
  posted: 'новые посты сверху',
  postedOld: 'старые посты сверху',
  views: 'по просмотрам',
  tempo: 'по темпу',
};

/** The hours the new posts are cut into are those of this computer's clock. */
const OWN_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Before the first "seen" the hits of the last half a day count as new. */
const FIRST_LOOK_MS = 12 * 3_600_000;

type Section = 'today' | 'posts' | 'videos' | 'ours' | 'accounts' | 'analytics';

const SECTIONS: { label: string; id: Section }[] = [
  { label: 'Сегодня', id: 'today' },
  { label: 'Посты', id: 'posts' },
  { label: 'Видео', id: 'videos' },
  { label: 'Аккаунты', id: 'ours' },
  { label: 'Сбор', id: 'accounts' },
  { label: 'Аналитика', id: 'analytics' },
];

/** A small list that drops from its name and closes on a press outside or Escape. */
function Menu({ label, children }: { label: string; children: ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (e: Event) => {
      if (box.current?.open && e.target instanceof Node && !box.current.contains(e.target)) box.current.open = false;
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && box.current) box.current.open = false;
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  return (
    <details className="menu" ref={box}>
      <summary>{label}</summary>
      <div className="menu-box">{children}</div>
    </details>
  );
}

const sectionOf = (route: Route): Section => (route[0] === 'posts' || route[0] === 'videos' || route[0] === 'ours' || route[0] === 'accounts' || route[0] === 'analytics' ? route[0] : 'today');

function summarize(created: number, rejected: { input: string; reason: string }[]): RunState {
  if (created === 0) {
    return { kind: 'error', text: rejected[0]?.reason ?? 'Нить не создана.' };
  }
  const tail = rejected.length > 0 ? ` Не принято: ${rejected.length}.` : '';
  const head = created === 1 ? 'Нить поставлена в очередь.' : `Поставлено в очередь нитей: ${created}.`;
  return { kind: 'ok', text: `${head}${tail} Ход виден во вкладке «нити».` };
}

export function App() {
  // 'checking' until the server says whether a password is needed.
  const [session, setSession] = useState<'checking' | 'in' | 'again' | 'out' | 'offline'>('checking');
  const [passwordOn, setPasswordOn] = useState(false);
  const route = useRoute();
  const section = sectionOf(route);
  const view: View = route[0] === 'threads' ? 'ready' : route[0] === 'new' ? 'new' : route[0] === 'old' ? 'old' : 'hits';
  const openPost = route[0] === 'hit' || route[0] === 'new' || route[0] === 'old' ? (route[1] ?? null) : null;
  const [feed, setFeed] = useState<FeedResponse | null>(null);
  // "Вчера": asked for only while it is open.
  const [older, setOlder] = useState<FeedResponse | null>(null);
  const [olderError, setOlderError] = useState<string | null>(null);
  const viewNow = useRef(view);
  viewNow.current = view;
  const [fresh, setFresh] = useState<FreshResponse | null>(null);
  const [freshError, setFreshError] = useState<string | null>(null);
  const [rising, setRising] = useState<RisingPost[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [orderKept, setOrder] = useKept('order', 'views');
  const order = ORDERS.find((o) => o.id === orderKept)?.id ?? 'views';
  const [seenKept, setSeen] = useKept('seen', '');
  const [firstLook] = useState(() => Date.now() - FIRST_LOOK_MS);
  const seenUntil = Number(seenKept) || firstLook;
  const [only, setOnly] = useState<'all' | 'fresh' | 'no-thread'>('all');
  // The system may ask for less motion (servers do by default), so the choice is the operator's, not the system's.
  const [motion, setMotion] = useKept('motion', 'on');
  useEffect(() => {
    document.documentElement.dataset.motion = motion;
  }, [motion]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [onlySoon, setOnlySoon] = useState(false);
  const [freshOrderKept, setFreshOrder] = useKept('fresh-order', 'received');
  const freshOrder = FRESH_ORDER.find((o) => o === freshOrderKept) ?? 'received';
  const [freshTopic, setFreshTopic] = useState<string | null>(null);
  const [links, setLinks] = useState('');
  const [linksState, setLinksState] = useState<RunState | null>(null);
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  /** The thread whose search is shown in the window as it goes. */
  const [logOf, setLogOf] = useState<number | null>(null);

  const load = useCallback(() => {
    fetchFeed()
      .then((f) => {
        setFeed(f);
        setLoadError(null);
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить ленту.'));
    fetchFresh()
      .then((f) => {
        setFresh(f);
        setFreshError(null);
      })
      .catch((err: unknown) => setFreshError(err instanceof Error ? err.message : 'Не удалось загрузить новые посты.'));
    // A hint, not the work itself: without it the feed is as good as before.
    fetchRising()
      .then(setRising)
      .catch(() => undefined);
    if (viewNow.current === 'old') {
      fetchFeed('yesterday')
        .then((f) => {
          setOlder(f);
          setOlderError(null);
        })
        .catch((err: unknown) => setOlderError(err instanceof Error ? err.message : 'Не удалось загрузить вчерашние залёты.'));
    }
  }, []);
  useEffect(() => {
    fetchSession()
      .then((s) => {
        setPasswordOn(s.required);
        setSession(s.ok ? 'in' : 'out');
      })
      .catch(() => setSession('offline'));
  }, []);
  useEffect(() => {
    // A session lost while the panel is open is asked for over the panel, so that nothing typed in it is lost.
    const out = () => setSession((s) => (s === 'in' || s === 'again' ? 'again' : 'out'));
    window.addEventListener(SIGNED_OUT, out);
    return () => window.removeEventListener(SIGNED_OUT, out);
  }, []);
  // The feed is asked for only after sign-in, otherwise the first thing on screen would be an error.
  useEffect(() => {
    if (session !== 'in') return;
    load();
    // A tab nobody looks at asks for nothing; it catches up the moment it is opened.
    const refresh = () => {
      if (!document.hidden) load();
    };
    const timer = setInterval(refresh, FEED_REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [session, load]);
  // Opening "Вчера" asks for it at once, not at the next refresh.
  useEffect(() => {
    if (session === 'in' && view === 'old') load();
  }, [session, view, load]);

  const isNew = useCallback((c: { hitAt: string | null }) => c.hitAt !== null && Date.parse(c.hitAt) > seenUntil, [seenUntil]);
  const listed = view === 'old' ? older : feed;
  const groups = useMemo(() => {
    const picked = (listed?.cards ?? []).filter(
      (c) =>
        (!category || c.category?.slug === category) &&
        (only !== 'fresh' || isNew(c)) &&
        (only !== 'no-thread' || c.continuations === 0) &&
        matchesQuery(c, query),
    );
    return groupByHero(orderCards(picked, order));
  }, [listed, category, only, isNew, query, order]);
  // The window leafs through the posts in the order they stand on the screen.
  const cards = useMemo(() => groups.flatMap((g) => [g.card, ...g.more]), [groups]);

  const received = useMemo(() => {
    const now = new Date();
    return (fresh?.cards ?? []).map((card) => ({ card, soon: fresh && card.canContinue ? hoursToHit(card, fresh.niche, now) : null }));
  }, [fresh]);
  const soonCount = received.filter((r) => r.soon !== null).length;
  const topics = useMemo(() => freshTopics(fresh?.cards ?? []), [fresh]);
  const shownFresh = useMemo(
    () => freshOrdered(received.filter((r) => (!onlySoon || r.soon !== null) && freshOfTopic(r.card, freshTopic) && matchesQuery(r.card, query)), freshOrder),
    [received, onlySoon, freshTopic, query, freshOrder],
  );
  const freshHours = useMemo(() => (freshByTime(freshOrder) ? hourGroups(shownFresh, (r) => freshAt(r.card, freshOrder), new Date(), OWN_ZONE) : null), [shownFresh, freshOrder]);

  /** Opens the hits with one filter and nothing else hiding them. */
  const showHits = (filter: 'fresh' | 'no-thread') => {
    setCategory(null);
    setQuery('');
    setOnly(filter);
    go([]);
  };
  // The time of the last hit seen, not of the click: a file may bring an older measurement later.
  const markSeen = () => {
    const times = (feed?.cards ?? []).map((c) => (c.hitAt ? Date.parse(c.hitAt) : 0));
    setSeen(String(Math.max(seenUntil, ...times)));
    setOnly('all');
  };

  // The number of new hits stands in the browser's tab, so that it is seen without opening the panel.
  const freshHits = (feed?.cards ?? []).filter(isNew).length;
  useEffect(() => {
    document.title = `${freshHits > 0 ? `(${freshHits}) ` : ''}X DAO · ${SECTIONS.find((s) => s.id === section)!.label}`;
  }, [freshHits, section]);

  const inForce: InForce[] =
    view === 'new'
      ? [
          ...(freshTopic !== null ? [{ label: topics.find((t) => t.slug === freshTopic)?.name ?? freshTopic, off: () => setFreshTopic(null) }] : []),
          ...(freshOrder !== 'received' ? [{ label: FRESH_LABEL[freshOrder], off: () => setFreshOrder('received') }] : []),
          ...(onlySoon ? [{ label: 'скоро залетят', off: () => setOnlySoon(false) }] : []),
        ]
      : [
          ...(category ? [{ label: feed?.categories.find((c) => c.slug === category)?.name ?? category, off: () => setCategory(null) }] : []),
          ...(only !== 'all' ? [{ label: only === 'fresh' ? 'новые залёты' : 'без нити', off: () => setOnly('all') }] : []),
          ...(order !== 'views' ? [{ label: ORDERS.find((o) => o.id === order)!.label, off: () => setOrder('views') }] : []),
        ];

  const openThread = (id: number) => go(['threads', id]);
  // The window opens over the tab it was opened from, and closing it returns there.
  const postPlace = view === 'new' ? 'new' : view === 'old' ? 'old' : 'hit';
  const closePost = useCallback(() => leave(postPlace === 'hit' ? [] : [postPlace]), [postPlace]);
  const leaf = view === 'new' ? { cards: shownFresh.map((r) => r.card), all: fresh?.cards } : { cards, all: listed?.cards };
  // A thread leads back to its post when that one is no longer in any list: it is asked for by itself.
  const [lone, setLone] = useState<FreshCard | null>(null);
  const [loneError, setLoneError] = useState<string | null>(null);
  const listedPost = leaf.all?.some((c) => c.postId === openPost) ?? null;
  useEffect(() => {
    setLoneError(null);
    if (!openPost || listedPost !== false) return;
    let current = true;
    fetchPost(openPost)
      .then((c) => current && setLone(c))
      .catch((err: unknown) => current && setLoneError(err instanceof Error ? err.message : 'Не удалось загрузить пост.'));
    return () => {
      current = false;
    };
  }, [openPost, listedPost]);
  const allPosts = listedPost === false && lone?.postId === openPost ? [...leaf.all!, lone] : listedPost ? leaf.all! : null;

  const stopRun = async (threadId: number) => {
    const problem = await stopThread(threadId);
    load();
    return problem;
  };

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setLinksState({ kind: 'error', text: 'В буфере обмена пусто.' });
        return;
      }
      setLinks((now) => (now.trim() ? `${now.trimEnd()}\n${text}` : text));
      setLinksState(null);
    } catch {
      setLinksState({ kind: 'error', text: 'Браузер не дал прочитать буфер обмена. Вставьте ссылки в поле сами: Ctrl+V.' });
    }
  };

  const runFromPost = async (postId: string) => {
    setRuns((r) => ({ ...r, [postId]: { kind: 'busy', text: 'Ставлю в очередь…' } }));
    try {
      const res = await createThread({ mode: 'similar_plot', postId });
      // The server answers with the thread that is going already instead of starting a second one for the same post.
      const going = res.threads.length === 1 && res.threads[0]!.status !== 'queued';
      setRuns((r) => ({ ...r, [postId]: going ? { kind: 'ok', text: 'Нить по этому посту уже идёт.' } : summarize(res.threads.length, res.rejected) }));
      if (res.threads.length > 0) load();
      if (res.threads.length === 1) setLogOf(res.threads[0]!.id);
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Не удалось создать нить.';
      setRuns((r) => ({ ...r, [postId]: { kind: 'error', text } }));
    }
  };

  const runFromLinks = async () => {
    const { valid, invalid } = parsePostUrls(links);
    if (valid.length === 0) {
      setLinksState({
        kind: 'error',
        text: invalid.length > 0 ? 'Ни одна строка не похожа на ссылку поста X.' : 'Вставьте хотя бы одну ссылку на пост X.',
      });
      return;
    }
    setLinksState({ kind: 'busy', text: 'Ставлю в очередь…' });
    try {
      const res = await createThread({ mode: 'similar_plot', urls: valid.map((v) => v.url) });
      const rejected = [...res.rejected, ...invalid.map((input) => ({ input, reason: 'Это не ссылка на пост X.' }))];
      setLinksState(summarize(res.threads.length, rejected));
      if (res.threads.length > 0) setLinks(invalid.join('\n'));
      if (res.threads.length === 1) setLogOf(res.threads[0]!.id);
    } catch (err) {
      setLinksState({ kind: 'error', text: err instanceof Error ? err.message : 'Не удалось создать нить.' });
    }
  };

  if (session === 'out') return <Login onDone={() => setSession('in')} />;
  if (session === 'checking') return <div className="page"><Loading text="Подключаюсь к серверу…" /></div>;
  if (session === 'offline') {
    return (
      <p className="empty page">
        Сервер панели не отвечает. Проверьте, что на сервере запущен <code>npm start</code>, и обновите страницу.
      </p>
    );
  }

  return (
    <div className="shell">
      {session === 'again' && <LoginAgain onDone={() => setSession('in')} />}
      <div className="shell-back" aria-hidden="true">
        <Mark />
      </div>
      <header className="topbar">
        <div className="brand">
          <Mark className="brand-mark" />
          <Wordmark className="brand-name" />
        </div>
        {/* What is set once and seldom touched: out of the way, under the niche's name. */}
        <Menu label={feed?.niche.name ?? 'Настройки'}>
          {feed && (
            <div className="menu-item">
              <span className="foot-label">Порог залёта</span>
              <span>
                от {compactNumber(feed.niche.minViews)} просмотров за {feed.niche.windowHours} ч
              </span>
              {!isDemo && <Rules niche={feed.niche} onChange={load} />}
            </div>
          )}
          <div className="menu-item">
            <span className="foot-label">Анимации</span>
            <button type="button" className="link-btn" aria-pressed={motion !== 'off'} onClick={() => setMotion(motion === 'off' ? 'on' : 'off')}>
              {motion === 'off' ? 'выключены, включить' : 'включены, выключить'}
            </button>
          </div>
          {passwordOn && (
            <div className="menu-item">
              <button type="button" className="link-btn" onClick={() => void logout().catch(() => undefined).finally(() => setSession('out'))}>
                Выйти из панели
              </button>
            </div>
          )}
        </Menu>
        <nav className="sections" aria-label="Разделы">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={section === s.id ? 'section is-current' : 'section'}
              aria-current={section === s.id ? 'page' : undefined}
              onClick={() => go(s.id === 'today' ? [] : [s.id])}
            >
              {s.label}
              {s.id === 'ours' && rising.length > 0 && (
                <b className="section-mark" title="Столько ваших постов сейчас разгоняется" aria-label={`разгоняется постов: ${rising.length}`}>
                  {rising.length}
                </b>
              )}
            </button>
          ))}
        </nav>
        {isDemo && <span className="demo-flag">демо-данные, сервер не подключён</span>}
      </header>

      {section === 'posts' && (
        <Guard place={route.join('/')} where="посты">
          <Posts open={idOf(route[1])} view={postsViewOf(route[1])} />
        </Guard>
      )}
      {section === 'videos' && (
        <Guard place={route.join('/')} where="видео">
          <Videos route={route} />
        </Guard>
      )}
      {section === 'ours' && (
        <Guard place={route.join('/')} where="аккаунты">
          <Ours route={route} rising={rising} />
        </Guard>
      )}
      {section === 'accounts' && (
        <Guard where="сбор">
          <Accounts />
        </Guard>
      )}
      {section === 'analytics' && (
        <Guard where="аналитика">
          <AnalyticsView />
        </Guard>
      )}

      <main className="page" hidden={section !== 'today'}>
        <div className="title-row">
          <h1>Продолжить нить</h1>
          {feed && view !== 'old' && (
            <p className="title-count">
              от {compactNumber(feed.niche.minViews)} просмотров за {feed.niche.windowHours} ч: <b>{feed.total}</b>
            </p>
          )}
          {feed && view === 'old' && older && (
            <p className="title-count">
              от {compactNumber(feed.niche.minViews)} просмотров, посты старше {feed.niche.windowHours} ч: <b>{older.total}</b>
            </p>
          )}
        </div>

        {loadError && (
          <div className="notice notice-error" role="alert">
            <span>Лента не загрузилась. {loadError}</span>
            <button type="button" className="btn" onClick={load}>
              Загрузить снова
            </button>
          </div>
        )}

        {feed?.stalled && (
          <div className="notice notice-error" role="status">
            <span>{feed.stalled}</span>
          </div>
        )}

        {view !== 'ready' && <RisingPosts posts={rising} />}

        {feed && (
          <>
            {view !== 'ready' && (
              <Todo
                feed={feed}
                fresh={freshHits}
                withoutThread={feed.cards.filter((c) => c.continuations === 0).length}
                onFresh={() => showHits('fresh')}
                onSeen={markSeen}
                onWithoutThread={() => showHits('no-thread')}
                onPosts={(list) => go(list === 'today' ? ['posts'] : ['posts', list])}
              />
            )}
            <div className="views" role="tablist" aria-label="Что показать">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'hits'}
                className={view === 'hits' ? 'chip is-on' : 'chip'}
                onClick={() => go([])}
              >
                залёты
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'old'}
                className={view === 'old' ? 'chip is-on' : 'chip'}
                title={`Залёты, которые вышли из окна в ${feed.niche.windowHours} ч: посты за двое суток до него.`}
                onClick={() => go(['old'])}
              >
                вчера {older && <b>{older.total}</b>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'new'}
                className={view === 'new' ? 'chip is-on' : 'chip'}
                onClick={() => go(['new'])}
              >
                новые {fresh && <b>{fresh.total}</b>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'ready'}
                className={view === 'ready' ? 'chip is-on' : 'chip'}
                onClick={() => go(['threads'])}
              >
                нити <b>{feed.readyThreads}</b>
              </button>
              {view !== 'ready' && (
                <input className="find" type="search" value={query} placeholder="Найти по герою, автору или тексту" aria-label="Найти пост" onChange={(e) => setQuery(e.target.value)} />
              )}
              {(view === 'hits' || view === 'old' || (view === 'new' && fresh && fresh.cards.length > 0)) && (
                <FiltersButton open={filtersOpen} onToggle={() => setFiltersOpen(!filtersOpen)} controls={view === 'new' ? 'fresh-filters' : 'feed-filters'} inForce={inForce} />
              )}
            </div>

            {view === 'new' && (
              <>
                {freshError && (
                  <div className="notice notice-error" role="alert">
                    <span>Новые посты не загрузились. {freshError}</span>
                    <button type="button" className="btn" onClick={load}>
                      Загрузить снова
                    </button>
                  </div>
                )}
                {fresh && (
                  <p className="story-note new-note">
                    Все посты, пришедшие за {fresh.hours} ч, по часам вашего компьютера. Залёт: от {Math.round(fresh.niche.minViews / 1000)}k просмотров, не старше{' '}
                    {fresh.niche.windowHours} ч.
                    {fresh.total > fresh.cards.length && ` Показаны последние ${fresh.cards.length} из ${fresh.total}.`}
                    {fresh.empty > 0 && ` Репосты и посты без слов не показаны: ${fresh.empty}.`}
                  </p>
                )}
                {fresh && fresh.cards.length > 0 && (
                  <div id="fresh-filters" hidden={!filtersOpen}>
                    <div className="filters" aria-label="Темы">
                      <button type="button" className={freshTopic === null ? 'chip is-on' : 'chip'} aria-pressed={freshTopic === null} onClick={() => setFreshTopic(null)}>
                        все темы <b>{fresh.cards.length}</b>
                      </button>
                      {topics.map((t) => (
                        <button
                          key={t.slug}
                          type="button"
                          className={`chip${t.tone ? ` tone-${t.tone}` : ''}${freshTopic === t.slug ? ' is-on' : ''}`}
                          aria-pressed={freshTopic === t.slug}
                          onClick={() => setFreshTopic(freshTopic === t.slug ? null : t.slug)}
                        >
                          {t.name} <b>{t.count}</b>
                        </button>
                      ))}
                    </div>
                    <div className="filters" aria-label="Порядок">
                      {FRESH_ORDER.map((o) => (
                        <button key={o} type="button" className={freshOrder === o ? 'chip is-on' : 'chip'} aria-pressed={freshOrder === o} onClick={() => setFreshOrder(o)}>
                          {FRESH_LABEL[o]}
                        </button>
                      ))}
                      {soonCount > 0 && (
                        <>
                          <span className="filters-gap" aria-hidden="true" />
                          <button type="button" className={onlySoon ? 'chip tone-warm is-on' : 'chip tone-warm'} aria-pressed={onlySoon} onClick={() => setOnlySoon(!onlySoon)}>
                            скоро залетят <b>{soonCount}</b>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
                {fresh && fresh.cards.length > 0 && shownFresh.length === 0 && (
                  <p className="empty">{query.trim() ? 'По этим словам ничего не нашлось.' : freshTopic !== null ? 'В этой теме сейчас ничего нет.' : 'Сейчас ни один пост не идёт к порогу.'}</p>
                )}
                {(freshHours ?? [{ key: 'all', label: null as string | null, rows: shownFresh }]).map((group) => (
                  <section key={group.key} className="hour-group" aria-label={group.label ?? undefined}>
                    {group.label && (
                      <h3 className="hour-head">
                        {group.label} <b>{group.rows.length}</b>
                      </h3>
                    )}
                  <div className="grid">
                    {group.rows.map(({ card, soon }) => (
                      <Card
                        key={card.postId}
                        card={card}
                        soon={soon}
                        run={runs[card.postId] ?? null}
                        onRun={runFromPost}
                        onOpen={(id) => go(['new', id], { stay: true })}
                        onThread={openThread}
                        typical={feed.threadMinutes}
                        onStop={stopRun}
                        onLog={setLogOf}
                      />
                    ))}
                  </div>
                  </section>
                ))}
                {fresh && fresh.cards.length === 0 && <p className="empty">За последние {fresh.hours} ч новых постов не приходило.</p>}
                {!fresh && !freshError && <Loading text="Загружаю новые посты…" />}
              </>
            )}

            {view === 'ready' && (
              <Guard place={route.join('/')} where="нити">
                <Threads open={idOf(route[1])} hero={idOf(route[2])} />
              </Guard>
            )}

            {view === 'old' && (
              <>
                {olderError && (
                  <div className="notice notice-error" role="alert">
                    <span>Вчерашние залёты не загрузились. {olderError}</span>
                    <button type="button" className="btn" onClick={load}>
                      Загрузить снова
                    </button>
                  </div>
                )}
                <p className="story-note new-note">
                  Залёты, которые уже вышли из окна в {feed.niche.windowHours} ч: посты за двое суток до него. Сильный сюжет стоит нити и через день.
                </p>
                {!older && !olderError && <Loading text="Загружаю вчерашние залёты…" />}
              </>
            )}

            {(view === 'hits' || (view === 'old' && older)) && (
              <>
                <div id="feed-filters" hidden={!filtersOpen}>
                  <div className="filters" aria-label="Категории">
                    <button
                      type="button"
                      className={category === null ? 'chip is-on' : 'chip'}
                      aria-pressed={category === null}
                      onClick={() => setCategory(null)}
                    >
                      все · от {Math.round(feed.niche.minViews / 1000)}k <b>{listed?.total ?? 0}</b>
                    </button>
                    {(listed?.categories ?? []).filter((c) => c.count > 0 || c.slug === category).map((c) => (
                      <button
                        key={c.slug}
                        type="button"
                        className={`chip tone-${c.tone}${category === c.slug ? ' is-on' : ''}`}
                        aria-pressed={category === c.slug}
                        onClick={() => setCategory(c.slug)}
                      >
                        {c.name} <b>{c.count}</b>
                      </button>
                    ))}
                  </div>

                  <div className="filters" aria-label="Порядок и отбор">
                    {ORDERS.map((o) => (
                      <button key={o.id} type="button" className={order === o.id ? 'chip is-on' : 'chip'} aria-pressed={order === o.id} onClick={() => setOrder(o.id)}>
                        {o.label}
                      </button>
                    ))}
                    <span className="filters-gap" aria-hidden="true" />
                    <button type="button" className={only === 'no-thread' ? 'chip is-on' : 'chip'} aria-pressed={only === 'no-thread'} onClick={() => setOnly(only === 'no-thread' ? 'all' : 'no-thread')}>
                      без нити
                    </button>
                    {view === 'hits' && (
                      <button type="button" className={only === 'fresh' ? 'chip is-on' : 'chip'} aria-pressed={only === 'fresh'} onClick={() => setOnly(only === 'fresh' ? 'all' : 'fresh')}>
                        новые залёты
                      </button>
                    )}
                  </div>
                </div>

                {view === 'hits' && (
                <details className="links" open={links !== '' || linksState !== null || undefined}>
                  <summary>Нить по своей ссылке</summary>
                  <textarea
                    value={links}
                    onChange={(e) => {
                      setLinks(e.target.value);
                      setLinksState(null);
                    }}
                    rows={2}
                    placeholder="Ссылки на посты X: одна или несколько, каждая с новой строки"
                    aria-label="Ссылки на посты X"
                    spellCheck={false}
                  />
                  <div className="links-row">
                    <button type="button" className="btn" title="Взять ссылки из буфера обмена" onClick={() => void paste()}>
                      Вставить
                    </button>
                    <button
                      type="button"
                      className="btn btn-solid"
                      onClick={runFromLinks}
                      disabled={linksState?.kind === 'busy'}
                    >
                      Похожий сюжет
                    </button>
                    {linksState && (
                      <span className={`run-note is-${linksState.kind}`} role="status">
                        {linksState.text}
                      </span>
                    )}
                  </div>
                </details>
                )}

                {groups.length > 0 ? (
                  <div className="grid">
                    {groups.map(({ card, more }) => (
                      <Card
                        key={card.postId}
                        card={card}
                        more={more}
                        isNew={view === 'hits' && (isNew(card) || more.some(isNew))}
                        run={runs[card.postId] ?? null}
                        onRun={runFromPost}
                        onOpen={(id) => go([postPlace, id], { stay: true })}
                        onThread={openThread}
                        typical={feed.threadMinutes}
                        onStop={stopRun}
                        onLog={setLogOf}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="empty">
                    {query.trim() || only !== 'all'
                      ? 'С таким отбором залётов нет. Снимите фильтр или измените слова поиска.'
                      : view === 'old'
                        ? 'За двое суток до окна залётов не было.'
                        : 'В этой категории залётов нет. Выберите другую или вставьте ссылку на пост выше.'}
                  </p>
                )}
              </>
            )}
          </>
        )}

        {!feed && !loadError && <Loading text="Загружаю ленту…" />}

        {openPost && loneError && (
          <p className="run-note is-error" role="alert">
            Пост не открылся. {loneError}
          </p>
        )}
        {allPosts && openPost && (
          <PostWindow
            cards={leaf.cards}
            all={allPosts}
            postId={openPost}
            run={runs[openPost] ?? null}
            onSelect={(id) => go([postPlace, id], { replace: true, stay: true })}
            onClose={closePost}
            onRun={runFromPost}
            onThread={openThread}
          />
        )}
        {logOf !== null && (
          <ThreadLog
            key={logOf}
            id={logOf}
            onClose={() => setLogOf(null)}
            onOpen={(id) => {
              setLogOf(null);
              openThread(id);
            }}
          />
        )}
      </main>
    </div>
  );
}
