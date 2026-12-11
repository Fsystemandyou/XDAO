import { parsePostUrls, type FeedResponse } from '@xdao/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createThread, fetchFeed, fetchSession, isDemo, logout } from './api';
import { Login } from './Login';
import { Accounts } from './Accounts';
import { AnalyticsView } from './Analytics';
import { Card, type RunState } from './Card';
import { Threads } from './Threads';

type View = 'hits' | 'ready';

type Section = 'today' | 'accounts' | 'analytics';

const SECTIONS: { label: string; id: Section | null }[] = [
  { label: 'Сегодня', id: 'today' },
  { label: 'Посты', id: null },
  { label: 'Мои аккаунты', id: 'accounts' },
  { label: 'Аналитика', id: 'analytics' },
];

function summarize(created: number, rejected: { input: string; reason: string }[]): RunState {
  if (created === 0) {
    return { kind: 'error', text: rejected[0]?.reason ?? 'Нить не создана.' };
  }
  const tail = rejected.length > 0 ? ` Не принято: ${rejected.length}.` : '';
  const head = created === 1 ? 'Нить поставлена в очередь.' : `Поставлено в очередь нитей: ${created}.`;
  return { kind: 'ok', text: `${head}${tail} Поиск героев подключится на этапе 4.` };
}

export function App() {
  // 'checking' until the server says whether a password is needed.
  const [session, setSession] = useState<'checking' | 'in' | 'out' | 'offline'>('checking');
  const [passwordOn, setPasswordOn] = useState(false);
  const [section, setSection] = useState<Section>('today');
  const [feed, setFeed] = useState<FeedResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>('hits');
  const [category, setCategory] = useState<string | null>(null);
  const [links, setLinks] = useState('');
  const [linksState, setLinksState] = useState<RunState | null>(null);
  const [runs, setRuns] = useState<Record<string, RunState>>({});

  const load = useCallback(() => {
    setLoadError(null);
    fetchFeed()
      .then(setFeed)
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить ленту.'));
  }, []);
  useEffect(() => {
    fetchSession()
      .then((s) => {
        setPasswordOn(s.required);
        setSession(s.ok ? 'in' : 'out');
      })
      .catch(() => setSession('offline'));
  }, []);
  // The feed is asked for only after sign-in, otherwise the first thing on screen would be an error.
  useEffect(() => {
    if (session === 'in') load();
  }, [session, load]);

  const cards = useMemo(() => {
    if (!feed) return [];
    return category ? feed.cards.filter((c) => c.category?.slug === category) : feed.cards;
  }, [feed, category]);

  const runFromPost = async (postId: string) => {
    setRuns((r) => ({ ...r, [postId]: { kind: 'busy', text: 'Ставлю в очередь…' } }));
    try {
      const res = await createThread({ mode: 'similar_plot', postId });
      setRuns((r) => ({ ...r, [postId]: summarize(res.threads.length, res.rejected) }));
      if (res.threads.length > 0) load();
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
    } catch (err) {
      setLinksState({ kind: 'error', text: err instanceof Error ? err.message : 'Не удалось создать нить.' });
    }
  };

  if (session === 'out') return <Login onDone={() => setSession('in')} />;
  if (session === 'checking') return <p className="empty page">Подключаюсь к серверу…</p>;
  if (session === 'offline') {
    return (
      <p className="empty page">
        Сервер панели не отвечает. Проверьте, что на сервере запущен <code>npm start</code>, и обновите страницу.
      </p>
    );
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">XD</span>
          <span className="brand-name">X DAO</span>
          {feed && <span className="brand-niche">{feed.niche.name}</span>}
        </div>
        <nav className="sections" aria-label="Разделы">
          {SECTIONS.map((s) =>
            s.id ? (
              <button
                key={s.label}
                type="button"
                className={section === s.id ? 'section is-current' : 'section'}
                aria-current={section === s.id ? 'page' : undefined}
                onClick={() => s.id && setSection(s.id)}
              >
                {s.label}
              </button>
            ) : (
              <span key={s.label} className="section is-off" title="Раздел ещё не собран">
                {s.label}
              </span>
            ),
          )}
        </nav>
        {isDemo && <span className="demo-flag">демо-данные, сервер не подключён</span>}
        {passwordOn && (
          <button
            type="button"
            className="section logout"
            onClick={() => void logout().finally(() => setSession('out'))}
          >
            Выйти
          </button>
        )}
      </header>

      {section === 'accounts' && <Accounts />}
      {section === 'analytics' && <AnalyticsView />}

      <main className="page" hidden={section !== 'today'}>
        <div className="title-row">
          <h1>Продолжить нить</h1>
          {feed && (
            <p className="title-count">
              залёты за {feed.niche.windowHours} ч: <b>{feed.total}</b>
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

        {feed && (
          <>
            <div className="views" role="tablist" aria-label="Что показать">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'hits'}
                className={view === 'hits' ? 'chip is-on' : 'chip'}
                onClick={() => setView('hits')}
              >
                залёты
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'ready'}
                className={view === 'ready' ? 'chip is-on' : 'chip'}
                onClick={() => setView('ready')}
              >
                нити <b>{feed.readyThreads}</b>
              </button>
            </div>

            {view === 'hits' ? (
              <>
                <div className="filters" aria-label="Категории">
                  <button
                    type="button"
                    className={category === null ? 'chip is-on' : 'chip'}
                    aria-pressed={category === null}
                    onClick={() => setCategory(null)}
                  >
                    все · от {Math.round(feed.niche.minViews / 1000)}k <b>{feed.total}</b>
                  </button>
                  {feed.categories.map((c) => (
                    <button
                      key={c.slug}
                      type="button"
                      className={`chip tone-${c.tone}${category === c.slug ? ' is-on' : ''}`}
                      aria-pressed={category === c.slug}
                      disabled={c.count === 0}
                      onClick={() => setCategory(c.slug)}
                    >
                      {c.name} <b>{c.count}</b>
                    </button>
                  ))}
                </div>

                <section className="links" aria-label="Нить по своим ссылкам">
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
                    <span className="links-label">Нить по ссылкам:</span>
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
                </section>

                {cards.length > 0 ? (
                  <div className="grid">
                    {cards.map((card) => (
                      <Card key={card.postId} card={card} run={runs[card.postId] ?? null} onRun={runFromPost} />
                    ))}
                  </div>
                ) : (
                  <p className="empty">
                    В этой категории залётов нет. Выберите другую или вставьте ссылку на пост выше.
                  </p>
                )}
              </>
            ) : (
              <Threads />
            )}
          </>
        )}

        {!feed && !loadError && <p className="empty">Загружаю ленту…</p>}
      </main>
    </div>
  );
}
