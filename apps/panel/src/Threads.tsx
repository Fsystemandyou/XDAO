import { REJECT_REASON_TEXT, agoLabel, clock, compactNumber, embedUrl, initials, watchUrl, type ThreadCandidate, type ThreadDetail, type ThreadSummary } from '@xdao/shared';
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
      <div className="card-part">
        <span className="foot-label">Уже в X?</span>
        <XCheck c={c} />
      </div>
      <div className="card-part">
        <span className="foot-label">Клип</span>
        <Clip c={c} />
      </div>
      <div className="card-part">
        <span className="foot-label">Текст поста</span>
        <PostText c={c} />
      </div>
      <Download c={c} />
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
      {!isDemo && clip.file.state === 'ready' && (
        <video src={`/api/clips/${clip.file.clipId}/file`} controls preload="metadata" />
      )}
      {!isDemo && clip.file.state !== 'ready' && (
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
      <ClipFile c={c} />
    </div>
  );
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1).replace('.', ',')} МБ`;
}

/** The state of the cut file under the clip. */
function ClipFile({ c }: { c: ThreadCandidate }) {
  const file = c.clip?.file;
  if (!file || file.state === 'none') return <p className="story-note">Файл ещё не вырезан, пока доступен только просмотр на YouTube.</p>;
  if (file.state === 'error') {
    return <p className="run-note is-error">Вырезать файл не удалось. {file.note} Попытка повторится сама.</p>;
  }
  return (
    <>
      <p className="row-meta">
        файл готов
        {file.durationS !== null && ` · ${Math.round(file.durationS)} с`}
        {file.width !== null && file.height !== null && ` · ${file.width}×${file.height}`}
        {file.bytes !== null && ` · ${megabytes(file.bytes)}`}
      </p>
      <p className="story-note">
        Проверено программой: картинка движется, звук есть.{file.note ? ` Замечание: ${file.note}.` : ''} Кто говорит, определено по субтитрам, посмотрите клип перед постом.
      </p>
    </>
  );
}

function XCheck({ c }: { c: ThreadCandidate }) {
  const { state, checkedAt, posts } = c.xCheck;
  const same = posts.filter((p) => p.sameStory === true);
  const rest = posts.filter((p) => p.sameStory !== true);
  const when = checkedAt ? ` Проверено ${agoLabel(checkedAt)}.` : '';

  const list = (items: typeof posts) => (
    <ul className="mentions">
      {items.map((p) => (
        <li key={p.url}>
          <div className="mention-head">
            <a href={p.url} target="_blank" rel="noreferrer">
              @{p.authorHandle}
            </a>
            <span>
              {p.views !== null ? `${compactNumber(p.views)} просмотров · ` : ''}
              {agoLabel(p.postedAt)}
            </span>
          </div>
          <p className="story-note">{p.text}</p>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="xcheck">
      {state === 'waiting' && <p className="story-note">Ещё не проверяли: поиск ждёт свободного агента.</p>}
      {state === 'clear' && <p className="run-note is-ok">Эту историю в X не нашли.{when}</p>}
      {state === 'unsorted' && (
        <p className="run-note is-warn">Героя упоминают в X, но про эту ли историю, ещё не разобрано.{when}</p>
      )}
      {state === 'found' && (
        <>
          <p className="run-note is-error">
            Эту историю уже постили: {same.length}.{when}
          </p>
          {list(same)}
        </>
      )}
      {rest.length > 0 && (
        <details className="more">
          <summary>Другие посты с этим именем: {rest.length}</summary>
          {list(rest)}
        </details>
      )}
    </div>
  );
}

function PostText({ c }: { c: ThreadCandidate }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
  if (!c.postText) {
    return <p className="story-note">{c.clipState === 'pending' ? 'Текст появится после поиска клипа.' : 'Текст ещё пишется.'}</p>;
  }
  const text = c.postText;
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => setCopied('yes'),
      () => setCopied('failed'),
    );
  };
  return (
    <>
      <p className="post-text">{text}</p>
      <div className="post-actions">
        <button type="button" className="btn" onClick={copy}>
          {copied === 'yes' ? 'Скопировано' : 'Скопировать текст'}
        </button>
        <span className="row-meta">{[...text].length} знаков</span>
      </div>
      {copied === 'failed' && <p className="run-note is-error">Браузер не дал скопировать. Выделите текст и скопируйте вручную.</p>}
      <p className="story-note">Текст написан ИИ по найденной истории. Сверьте факты с источниками выше.</p>
    </>
  );
}

function Download({ c }: { c: ThreadCandidate }) {
  const hasVideo = c.clip?.file.state === 'ready';
  const hasText = Boolean(c.postText);
  if (!hasVideo && !hasText) return null;
  const label = hasVideo && hasText ? 'Скачать видео и текст' : hasVideo ? 'Скачать видео (текста ещё нет)' : 'Скачать текст (видео нет)';
  if (isDemo) {
    return (
      <button type="button" className="btn btn-solid btn-wide" disabled title="В демо-режиме файлов нет">
        {label}
      </button>
    );
  }
  return (
    <a className="btn btn-solid btn-wide" href={`/api/candidates/${c.id}/package`} download>
      {label}
    </a>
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
