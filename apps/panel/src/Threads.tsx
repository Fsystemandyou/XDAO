import { REJECT_REASON_TEXT, agoLabel, clock, embedUrl, initials, watchUrl, type ThreadCandidate, type ThreadDetail, type ThreadSummary } from '@xdao/shared';
import { isDemo } from './api';
import { useCallback, useEffect, useState } from 'react';
import { fetchThread, fetchThreads } from './api';

const STATUS: Record<ThreadSummary['status'], string> = {
  queued: 'в очереди',
  analyzing: 'разбор сюжета',
  searching: 'поиск героев',
  filtering: 'отсев',
  clipping: 'поиск клипов',
  done: 'готова',
  partial: 'готова частично',
  failed: 'остановлена',
};
const RUNNING = new Set<ThreadSummary['status']>(['queued', 'analyzing', 'searching', 'filtering', 'clipping']);

function Hero({ c }: { c: ThreadCandidate }) {
  return (
    <article className="card">
      <header className="card-head">
        {c.imageUrl ? (
          <img className="avatar" src={c.imageUrl} alt="" loading="lazy" />
        ) : (
          <span className="avatar avatar-blank" aria-hidden="true">
            {initials(c.name)}
          </span>
        )}
        <div className="who">
          <h2>{c.name}</h2>
          {c.yearPublic !== null && <span className="tag tone-cool">{c.yearPublic}</span>}
        </div>
        {c.fame !== null && (
          <div className="reach" title="Известность по шкале 0–100">
            <strong>{c.fame}</strong>
            <span>известность</span>
          </div>
        )}
      </header>
      {(c.descriptor || c.hasWiki || c.birthYear !== null) && (
        <p className="descriptor">
          {c.descriptor}
          {c.birthYear !== null && <> (род. {c.birthYear})</>}
          {c.hasWiki && <span className="wiki">wiki</span>}
        </p>
      )}
      <p className="post is-open">{c.story}</p>
      <div className="facts">
        {c.counterpart && <span className="fact">вторая сторона: {c.counterpart}</span>}
        <span className={c.nichePosts > 0 ? 'fact' : 'fact fact-quiet'}>постили в нише: {c.nichePosts}</span>
        <span className="fact fact-quiet">раунд {c.round}{c.period ? ` · ${c.period}` : ''}</span>
      </div>
      <ul className="sources">
        {c.sources.map((s) => (
          <li key={s.url}>
            <a href={s.url} target="_blank" rel="noreferrer">
              {s.title ?? new URL(s.url).hostname}
            </a>
          </li>
        ))}
      </ul>
      <footer className="card-foot">
        <span className="foot-label">Клип</span>
        <Clip c={c} />
      </footer>
    </article>
  );
}

const CLIP_STATE: Record<ThreadCandidate['clipState'], string> = {
  pending: 'Клип ещё не искали.',
  found: '',
  none: 'Подходящего ролика не нашлось.',
  error: 'Клип проверить не удалось.',
};

function Clip({ c }: { c: ThreadCandidate }) {
  if (!c.clip) {
    return (
      <p className="story-note">
        {CLIP_STATE[c.clipState]}
        {c.clipState === 'error' && c.clipNote ? ` ${c.clipNote}` : ''}
      </p>
    );
  }
  const { clip } = c;
  return (
    <div className="clip">
      {/* The demo clip is invented, so there is nothing to play. */}
      {!isDemo && (
        <iframe
          src={embedUrl(clip.youtubeId, clip.startS, clip.endS)}
          title={`Клип: ${c.name}`}
          loading="lazy"
          allow="encrypted-media; picture-in-picture"
          allowFullScreen
        />
      )}
      <p className="story-note">
        <a href={watchUrl(clip.youtubeId, clip.startS)} target="_blank" rel="noreferrer">
          {clip.title ?? 'Открыть на YouTube'}
        </a>
        {clip.channel && ` · ${clip.channel}`}
      </p>
      <p className="row-meta">
        {clock(clip.startS)}–{clock(clip.endS)} · говорит {clip.speaker === 'hero' ? 'сам герой' : 'вторая сторона'}
        {clip.quote && ` · «${clip.quote}»`}
      </p>
      <p className="story-note">Кто говорит, определено по субтитрам. Картинку (живая съёмка или фото) проверьте глазами.</p>
    </div>
  );
}

function Detail({ id, onBack }: { id: number; onBack: () => void }) {
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchThread(id)
      .then((t) => {
        setThread(t);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить нить.'));
  }, [id]);
  useEffect(() => {
    load();
    // A running thread changes by itself: keep the screen fresh.
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  if (error) return <p className="empty">Нить не загрузилась. {error}</p>;
  if (!thread) return <p className="empty">Загружаю нить…</p>;

  const accepted = thread.candidates.filter((c) => c.status === 'accepted');
  const others = thread.candidates.filter((c) => c.status !== 'accepted');

  return (
    <section>
      <div className="thread-head">
        <button type="button" className="btn" onClick={onBack}>
          К списку нитей
        </button>
        <span className={`state state-thread-${thread.status}`}>{STATUS[thread.status]}</span>
        <span className="links-label">
          раунд {thread.round} из 3 · годных героев {accepted.length} из 5
        </span>
      </div>
      {thread.error && <p className="run-note is-error">{thread.error}</p>}

      {thread.plot && (
        <dl className="story thread-plot">
          <dt>Сюжет</dt>
          <dd>{thread.plot.plot}</dd>
          {thread.plot.shockType && (
            <>
              <dt>Шок</dt>
              <dd>{thread.plot.shockType}</dd>
            </>
          )}
          {thread.plot.antagonist && (
            <>
              <dt>Противник</dt>
              <dd>{thread.plot.antagonist}</dd>
            </>
          )}
          {thread.plot.mustHave.length > 0 && (
            <>
              <dt>Признаки</dt>
              <dd>{thread.plot.mustHave.join('; ')}</dd>
            </>
          )}
        </dl>
      )}

      {accepted.length > 0 ? (
        <div className="grid">
          {accepted.map((c) => (
            <Hero key={c.id} c={c} />
          ))}
        </div>
      ) : (
        <p className="empty">
          {RUNNING.has(thread.status) ? 'Годных героев пока нет, поиск продолжается.' : 'Годных героев не найдено.'}
        </p>
      )}

      {others.length > 0 && (
        <details className="rejected">
          <summary>Не прошли отсев: {others.length}</summary>
          <div className="rows">
            {others.map((c) => (
              <div key={c.id} className="row">
                <div className="row-main">
                  <span className="row-name">{c.name}</span>
                </div>
                <p className="row-hint">{c.story}</p>
                <p className="row-meta">
                  {c.status === 'manual' ? 'на ручную проверку: ' : 'причина: '}
                  {REJECT_REASON_TEXT[c.rejectReason ?? ''] ?? c.rejectReason ?? 'не указана'}
                  {c.yearPublic !== null && ` · ${c.yearPublic}`}
                  {c.fame !== null && ` · известность ${c.fame}`}
                </p>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

/** The list of threads and, when one is opened, its heroes. */
export function Threads() {
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(() => {
    fetchThreads()
      .then((t) => {
        setThreads(t);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить нити.'));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  if (open !== null) return <Detail id={open} onBack={() => setOpen(null)} />;
  if (error) return <p className="empty">Нити не загрузились. {error}</p>;
  if (!threads) return <p className="empty">Загружаю нити…</p>;
  if (threads.length === 0) {
    return <p className="empty">Нитей пока нет. Запустите первую кнопкой «+ Похожий сюжет» на карточке залёта.</p>;
  }

  return (
    <div className="rows">
      {threads.map((t) => (
        <div key={t.id} className="row">
          <div className="row-main">
            <span className={`state state-thread-${t.status}`}>{STATUS[t.status]}</span>
            <span className="row-name">{t.plot ?? 'сюжет ещё не разобран'}</span>
          </div>
          <p className="row-hint">
            {t.heroName ? `${t.heroName}: ` : ''}
            {t.sourceText ?? 'нить по ссылке'}
          </p>
          <p className="row-meta">
            создана {agoLabel(t.createdAt)} · раунд {t.round} · годных {t.accepted} из найденных {t.found}
            {t.error && ` · ${t.error}`}
          </p>
          <div className="row-actions">
            <button type="button" className="btn" onClick={() => setOpen(t.id)}>
              Открыть
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
