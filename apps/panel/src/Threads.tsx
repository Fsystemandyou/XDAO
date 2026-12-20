import { REJECT_REASON_TEXT, agoLabel, alreadyPosted, compactNumber, countWord, embedUrl, isOwnFile, recordSource, timecodes, watchUrl, type ThreadCandidate, type ThreadDetail, type ThreadSummary } from '@xdao/shared';
import { isDemo } from './api';
import { StyleClip } from './ClipStyler';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { askAllClips, fetchThread, fetchThreads, stopThread } from './api';
import { composeOnX, searchOnX } from './links';
import { go } from './route';
import { Facts, FindClip, host, isMoving, isOpen, PostEditor, StylePicker, TakeHero, Trim, useAsk, useNewest, useRefresh, WriteBox } from './Writing';
import { Loading } from './Logo';
import { opensCard } from './motion';
import { CardClip } from './CardClip';
import { Videos } from './Recorder';
import { ThreadLog } from './ThreadLog';
import { PostedCover, PostedStrip } from './Posted';
import { ToVideo } from './Videos';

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

/** The size of the person in three numbers, and what the niche has already posted about them. */
export function Figures({ c }: { c: ThreadCandidate }) {
  const { youtubeMax, xBest21d, wikiPerDay } = c.figures;
  return (
    <div className="facts">
      {youtubeMax !== null && (
        <span className="fact" title="Самое просматриваемое видео, где герой назван в заголовке">
          YouTube {compactNumber(youtubeMax)} <i>макс.</i>
        </span>
      )}
      {xBest21d !== null && (
        <span className="fact" title="Лучший пост о герое в X за 21 день из тех, что видели агенты">
          X {compactNumber(xBest21d)} <i>21 д.</i>
        </span>
      )}
      {wikiPerDay !== null && (
        <span className="fact" title="Читателей статьи о герое в английской Википедии, в среднем за год">
          Wiki {compactNumber(wikiPerDay)} <i>/день</i>
        </span>
      )}
      {c.xCheck.state === 'found' && <span className="fact fact-alert">в X уже постили: {c.xCheck.posts.filter((p) => p.sameStory === true).length}</span>}
      {c.xCheck.state === 'clear' && <span className="fact fact-ours">в X не нашли</span>}
    </div>
  );
}

function Hero({ c, onChange, onOpenPost, onRead }: { c: ThreadCandidate; onChange: () => void; onOpenPost: () => void; onRead: () => void }) {
  const month = c.monthPosts;
  const ready = !isDemo && c.clip?.file.state === 'ready';
  return (
    <article className="card hero-card" onClick={opensCard(onRead)}>
      <PostedCover posted={alreadyPosted(c)} id={`hero-${c.id}`} candidateId={c.id} onChange={onChange} />
      <div className="shot-box">
        {ready ? (
          <CardClip className="hero-video" src={clipUrl(c)} poster={posterUrl(c)} seconds={c.clip!.file.durationS} />
        ) : c.imageUrl ? (
          <img className="hero-video" src={c.imageUrl.replace('?width=160', '?width=640')} alt="" loading="lazy" />
        ) : (
          <p className="post-video is-none">{c.clip ? 'файл клипа не готов' : clipState(c) || 'без клипа'}</p>
        )}
        {month.length > 0 && (
          <p className="month-posts">
            за месяц в нише: {month.map((p) => `${p.views === null ? '?' : compactNumber(p.views)} @${p.author}`).join(' · ')}
          </p>
        )}
      </div>
      <div className="who">
        <h2>{c.name}</h2>
        {c.yearPublic !== null && <span className="tag tone-cool">{c.yearPublic}</span>}
      </div>
      {(c.descriptor || c.hasWiki || c.birthYear !== null) && (
        <p className="descriptor">
          {c.descriptor}
          {c.birthYear !== null && <> (род. {c.birthYear})</>}
          {c.hasWiki && <span className="wiki">wiki</span>}
        </p>
      )}
      <Elsewhere c={c} />
      <p className="post">{c.story}</p>
      <button type="button" className="link-btn" onClick={onRead}>
        Читать полностью
      </button>
      <Figures c={c} />
      {c.clip && <ClipNote c={c} />}
      <WriteBox c={c} onChange={onChange} onOpenPost={onOpenPost} />
    </article>
  );
}

/** The same person is a hero of another thread: what is done there need not be paid for twice. */
function Elsewhere({ c }: { c: ThreadCandidate }) {
  if (c.elsewhere.length === 0) return null;
  return (
    <p className="run-note is-warn">
      Уже есть:{' '}
      {c.elsewhere.map((o, i) => (
        <span key={o.id}>
          {i > 0 && ', '}
          <a href={`#/threads/${o.threadId}/${o.id}`}>нить {o.threadId}</a>
          {o.posted ? ' (запощен)' : o.text ? ' (есть текст)' : o.clip ? ' (есть клип)' : ''}
        </span>
      ))}
    </p>
  );
}

/** In one line: does the clip show the event or only tell about it. */
function ClipNote({ c }: { c: ThreadCandidate }) {
  const { showsAction } = c.clip!;
  if (showsAction === null) return null;
  return <p className="row-meta">{showsAction ? 'событие в кадре' : 'в клипе о событии только говорят'}</p>;
}

/** The player must not show the old file after the clip was cut anew, so the address changes with the file. */
export const posterUrl = (c: ThreadCandidate) => `/api/clips/${c.clip!.file.clipId}/poster?v=${c.clip!.startS}-${c.clip!.endS}-${c.clip!.file.bytes ?? 0}`;
export const clipUrl = (c: ThreadCandidate) => `/api/clips/${c.clip!.file.clipId}/file?v=${c.clip!.startS}-${c.clip!.endS}-${c.clip!.file.bytes ?? 0}`;

interface DetailProps {
  c: ThreadCandidate;
  back: string;
  onBack: () => void;
  onChange: () => void;
  /** Where the hero comes from, in a few words. */
  extra?: ReactNode;
  /** What else is done with the finished post: the last buttons of the row under the name. */
  marks?: ReactNode;
  /** Set where the post can be put away. */
  aside?: ReactNode;
  /** How the topic and the published post are doing. */
  numbers?: ReactNode;
  onStep?: (by: 1 | -1) => void;
}

/**
 * Everything about one hero. Under the name: what it takes to publish, in the order it is done. Below: the text with
 * its own buttons on the left, the clip with its own on the right. Arrows go to the neighbours.
 */
export function HeroDetail({ c, back, onBack, onChange, extra, marks, aside, numbers, onStep }: DetailProps) {
  useEffect(() => {
    if (!onStep) return;
    const key = (e: KeyboardEvent) => {
      // Arrows inside a field or the player belong to it.
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, video, select')) return;
      // Alt+Left is the browser's "back", Ctrl and Shift with arrows select text.
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === 'ArrowRight') onStep(1);
      if (e.key === 'ArrowLeft') onStep(-1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onStep]);
  return (
    <section>
      <div className="thread-head">
        <button type="button" className="btn" onClick={onBack}>
          {back}
        </button>
        {onStep && (
          <>
            <button type="button" className="btn" onClick={() => onStep(-1)} aria-label="Предыдущий герой">
              ←
            </button>
            <button type="button" className="btn" onClick={() => onStep(1)} aria-label="Следующий герой">
              →
            </button>
          </>
        )}
        {extra}
      </div>
      <h2 className="post-title">{c.name}</h2>
      {c.postedAt === null && <PostedStrip posted={alreadyPosted(c)} />}
      <Elsewhere c={c} />
      {numbers}
      {c.postText && (
        <div className="publish">
          <CopyButton text={c.postText} />
          <DownloadClip c={c} />
          {!c.postedAt && <ComposeLink text={c.postText} />}
          {marks}
          {/* The remarks stand below the text, and the text can be copied from here: they must be seen first. */}
          {(c.remarks.length > 0 || !c.checked) && (
            <button type="button" className="fact fact-warn publish-warn" onClick={() => document.getElementById('post-check')?.scrollIntoView({ block: 'center' })}>
              {c.remarks.length > 0 ? `есть замечания: ${c.remarks.length}` : 'не сверено с фактами'} ↓
            </button>
          )}
          <div className="publish-aside">
            <DownloadAll c={c} />
            {aside}
          </div>
        </div>
      )}
      <div className="post-detail">
        <div>
          {c.postText ? (
            <PostEditor c={c} onChange={onChange} />
          ) : (
            <>
              <StylePicker />
              <WriteBox c={c} onChange={onChange} onOpenPost={() => undefined} />
            </>
          )}
          {c.hasFacts && <Facts key={`${c.id}-${c.hasFacts}`} id={c.id} />}
          {/* With the text written the story is only for looking things up. */}
          <details className="card-part found-facts" open={!c.postText}>
            <summary>История героя и источники</summary>
            <p className="story-note story-full">{c.story}</p>
            <ul className="sources">
              {c.sources.map((s) => (
                <li key={s.url}>
                  <a href={s.url} target="_blank" rel="noreferrer">
                    {s.title ?? host(s.url)}
                  </a>
                </li>
              ))}
            </ul>
          </details>
        </div>
        <div>
          <Clip c={c} onChange={onChange} />
          <Figures c={c} />
          <div className="facts">
            {c.counterpart && <span className="fact">вторая сторона: {c.counterpart}</span>}
            {c.fame !== null && <span className="fact fact-quiet">известность {c.fame} из 100</span>}
            <span className="fact fact-quiet">
              раунд {c.round}
              {c.period ? ` · ${c.period}` : ''}
            </span>
          </div>
          {c.monthPosts.length > 0 && (
            <div className="card-part">
              <span className="foot-label">Ниша за месяц писала о герое: {c.nichePosts}</span>
              <ul className="sources">
                {c.monthPosts.map((p) => (
                  <li key={p.url}>
                    <a href={p.url} target="_blank" rel="noreferrer">
                      @{p.author} · {p.views === null ? 'просмотры неизвестны' : compactNumber(p.views)}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="card-part">
            <span className="foot-label">Уже в X?</span>
            <XCheck c={c} />
          </div>
        </div>
      </div>
    </section>
  );
}

/** Opens X with the text in place; the operator attaches the clip and publishes. */
export function ComposeLink({ text }: { text: string }) {
  return (
    <a className="btn" href={composeOnX(text)} target="_blank" rel="noreferrer" title="Откроется окно нового поста в X с этим текстом. Клип приложите сами.">
      Открыть в X
    </a>
  );
}

export function CopyButton({ text }: { text: string }) {
  const { copied, copy } = useCopy(text);
  return (
    <>
      <button type="button" className="btn btn-solid" onClick={() => copy(text)}>
        {copied === 'yes' ? 'Скопировано' : 'Скопировать'}
      </button>
      {copied === 'failed' && <p className="run-note is-error">Браузер не дал скопировать. Выделите текст и скопируйте вручную.</p>}
    </>
  );
}

const CLIP_STATE: Record<ThreadCandidate['clipState'], string> = {
  pending: 'Клип ещё не искали.',
  found: '',
  none: 'Подходящего ролика не нашлось.',
  error: 'Клип проверить не удалось.',
};

const clipState = (c: ThreadCandidate) => (c.clipWaiting ? 'Клип ищется.' : CLIP_STATE[c.clipState]);

export function Clip({ c, onChange }: { c: ThreadCandidate; onChange: () => void }) {
  const player = useRef<HTMLVideoElement>(null);
  if (!c.clip) {
    return (
      <div className="clip">
        {c.recordOnly ? (
          <p className="story-note">
            {c.videos.length > 0
              ? c.videos.some((v) => v.moment)
                ? 'Отрезок найден. В боте нажмите «✂️ Порезать», вставьте ссылку, а следующим сообщением таймкоды: бот пришлёт готовый кусок. Края проверьте глазами, ИИ может ошибиться на пару секунд.'
                : c.canWatch
                  ? 'Таймкоды ИИ ищет сам: смотрит ролики и называет отрезок, который надо скачать. Короткий ролик можно брать целиком.'
                  : 'Ролики найдены. Чтобы панель сама называла отрезок, вставьте ключ Gemini ниже. Без него отрезок можно выбрать самому: «Скачать отрезок».'
              : c.clipNote && c.clipState !== 'pending'
                ? `${clipState(c)} ${c.clipNote === clipState(c) ? '' : c.clipNote}`
                : 'Ссылок на ролики пока нет: панель ищет их на YouTube по очереди. «Найти ролики» поставит этого героя вперёд.'}
          </p>
        ) : c.clipRestUntil ? (
          <p className="story-note">
            YouTube сейчас отказывает серверу. Панель сама вернётся за клипом в {new Date(c.clipRestUntil).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}.{' '}
            {c.videos.length > 0 ? 'Не хотите ждать: запишите отрезок из ролика ниже.' : 'Не хотите ждать: «Найти клип» найдёт ролики на YouTube и даст ссылки.'}
          </p>
        ) : (
          <p className="story-note">
            {clipState(c)}
            {/* While the search goes on, only the word that it waits for YouTube: the trouble of a first attempt is not news yet. */}
            {c.clipNote && (c.clipState === 'error' || (c.clipState === 'pending' && c.clipNote.startsWith('YouTube пока'))) ? ` ${c.clipNote}` : ''}
          </p>
        )}
        <Videos c={c} onChange={onChange} />
        <FindClip c={c} onChange={onChange} />
      </div>
    );
  }
  const { clip } = c;
  const recorded = recordSource(clip.youtubeId);
  return (
    <div className="clip">
      {/* The demo clip is invented, so there is nothing to play. */}
      {!isDemo && clip.file.state === 'ready' && (
        <video ref={player} src={clipUrl(c)} controls preload="metadata" />
      )}
      {!isDemo && clip.file.state !== 'ready' && !isOwnFile(clip.youtubeId) && (
        <iframe
          src={embedUrl(clip.youtubeId, clip.startS, clip.endS)}
          title={`Клип: ${c.name}`}
          loading="lazy"
          // YouTube's player refuses to play ("error 153") when it is not told which site embeds it,
          // and the proxy in front of the panel (scripts/https.ps1) tells other sites nothing by default.
          referrerPolicy="strict-origin-when-cross-origin"
          allow="encrypted-media; picture-in-picture"
          allowFullScreen
        />
      )}
      <p className="story-note">
        {recorded ? (
          <>
            Записан вами:{' '}
            <a href={watchUrl(recorded.youtubeId, recorded.startS)} target="_blank" rel="noreferrer">
              {clip.title ?? 'ролик на YouTube'}
            </a>
          </>
        ) : isOwnFile(clip.youtubeId) ? (
          'Ваш файл'
        ) : (
          <a href={watchUrl(clip.youtubeId, clip.startS)} target="_blank" rel="noreferrer">
            {clip.title ?? 'Открыть на YouTube'}
          </a>
        )}
        {clip.channel && ` · ${clip.channel}`}
      </p>
      <p className="row-meta">
        {timecodes(clip.startS, clip.endS)}
        {clip.speaker !== 'unknown' && ` · говорит ${clip.speaker === 'hero' ? 'сам герой' : 'вторая сторона'}`}
        {clip.quote && ` · «${clip.quote}»`}
      </p>
      {clip.showsAction === true && <p className="row-meta">Событие в кадре{clip.seenNote ? `: ${clip.seenNote}` : '.'}</p>}
      {clip.showsAction === false && <p className="run-note">{clip.seenNote ?? 'Само событие в ролике не показано, о нём только говорят.'}</p>}
      <span className="foot-label">Клип</span>
      <div className="clip-actions">
        {clip.file.state === 'ready' && <ToVideo from={{ clipId: clip.file.clipId }} />}
        {/* With a text written the same button stands beside it, at the top. */}
        {!c.postText && <DownloadClip c={c} />}
        {clip.file.state === 'ready' && <Trim c={c} player={() => player.current} onChange={onChange} />}
        {clip.file.state === 'ready' && <StyleClip key={clip.file.clipId} c={c} player={() => player.current} onChange={onChange} />}
        <FindClip c={c} onChange={onChange} />
      </div>
      <ClipFile c={c} />
      <Videos c={c} onChange={onChange} />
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
  if (file.state === 'error' && c.recordOnly) return <p className="story-note">Место в ролике найдено, но файла нет: сервер ролики не скачивает. Возьмите его кнопкой «Скачать отрезок» ниже.</p>;
  if (file.state === 'error') {
    return <p className="run-note is-error">Вырезать файл не удалось. {file.note} {file.retrying ? 'Попытка повторится сама.' : 'Больше панель не пробует: найдите другой клип или дайте свой ролик.'}</p>;
  }
  return (
    <>
      <p className="row-meta">
        файл готов
        {file.durationS !== null && ` · ${Math.round(file.durationS)} с`}
        {file.width !== null && file.height !== null && ` · ${file.width}×${file.height}`}
        {file.bytes !== null && ` · ${megabytes(file.bytes)}`}
        {file.style && ' · оформлен'}
      </p>
      <p className="story-note">
        Проверено программой: картинка движется, звук есть.{file.note ? ` Замечание: ${file.note}.` : ''} {isOwnFile(c.clip?.youtubeId ?? '') ? 'Слова в нём панель распознаёт сама перед текстом и сверкой фактов.' : 'Кто говорит, определено по субтитрам, посмотрите клип перед постом.'}
      </p>
    </>
  );
}

export function XCheck({ c }: { c: ThreadCandidate }) {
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
      {state === 'waiting' && (
        <p className="story-note">
          Сама панель в X не ищет.{' '}
          <a href={searchOnX(c.name)} target="_blank" rel="noreferrer">
            Поискать «{c.name}» в X за месяц ↗
          </a>
        </p>
      )}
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

/** "Copied" is said only of the text that is on the screen now: after an edit the clipboard holds the old one. */
export function useCopy(current: string) {
  const [done, setDone] = useState<{ text: string; how: 'yes' | 'failed' } | null>(null);
  const copy = (text: string) => {
    // A page opened by plain http from another computer has no clipboard at all.
    if (!navigator.clipboard) return setDone({ text, how: 'failed' });
    navigator.clipboard.writeText(text).then(
      () => setDone({ text, how: 'yes' }),
      () => setDone({ text, how: 'failed' }),
    );
  };
  return { copied: done && done.text === current ? done.how : ('no' as const), copy };
}

function DownloadClip({ c }: { c: ThreadCandidate }) {
  if (c.clip?.file.state !== 'ready') return null;
  if (isDemo) {
    return (
      <button type="button" className="btn" disabled title="В демо-режиме файлов нет">
        Скачать клип
      </button>
    );
  }
  return (
    <a className="btn" href={`${clipUrl(c)}&download=1`} download>
      Скачать клип
    </a>
  );
}

function DownloadAll({ c }: { c: ThreadCandidate }) {
  if (isDemo) return null;
  return (
    <a className="quiet-btn" href={`/api/candidates/${c.id}/package`} download title="Архив: клип, текст и заметка с источниками">
      Скачать архивом
    </a>
  );
}

/** Asks for the clips the thread left out, in one go. It spends the subscription, so the number and the time are said beforehand. */
function AllClips({ thread, onChange }: { thread: ThreadDetail; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const left = thread.candidates.filter((c) => c.status === 'accepted' && c.clipState === 'pending' && !c.clipWaiting && !(c.recordOnly && c.videos.length > 0 && (!c.canWatch || c.videos.every((v) => v.unfit) || c.videos.some((v) => v.moment))));
  const recordOnly = left.some((c) => c.recordOnly);
  const asked = left.filter((c) => isOpen(c) && c.job?.kind === 'clip').length;
  const n = left.length - asked;
  if (RUNNING.has(thread.status) || left.length === 0) return null;
  const ask = async () => {
    setBusy(true);
    setProblem(await askAllClips(thread.id).catch(() => 'Сервер панели не отвечает.'));
    setBusy(false);
    onChange();
  };
  return (
    <div className="all-clips">
      {n > 0 && (
        <button type="button" className="btn" disabled={busy} onClick={() => void ask()}>
          {recordOnly ? (left[0]!.canWatch ? 'Найти таймкоды всем' : 'Найти ролики всем') : 'Найти клипы всем'}: {n}
        </button>
      )}
      <span className="story-note">
        {asked > 0 && recordOnly && `Ищутся ролики: ${asked}. `}
        {asked > 0 && !recordOnly && `Ищутся клипы: ${asked}. `}
        {n > 0 && recordOnly && `У ${n} ${countWord(n, ['героя', 'героев', 'героев'])} ${left[0]!.canWatch ? 'отрезок ещё не найден. ИИ смотрит ролики по одному, около минуты на каждый; бесплатно до 8 часов роликов в сутки.' : 'ещё нет ссылок на ролики. Это тратит подписку Claude.'}`}
        {n > 0 && !recordOnly && `У ${n} ${countWord(n, ['героя', 'героев', 'героев'])} клип ещё не искали. Ищутся по одному, по несколько минут на каждого, и тратят подписку Claude.`}
      </span>
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/** What a running thread is doing and how long it has been at it; a wrong plot is stopped here. */
/** Clips are still looked for a day after the thread's end: the server does it by itself. */
function YouTubeRests({ thread }: { thread: ThreadDetail }) {
  const waits = thread.candidates.some((c) => c.status === 'accepted' && c.clipState === 'pending');
  const goesOn = RUNNING.has(thread.status) || (thread.error === null && thread.finishedAt !== null && Date.now() - Date.parse(thread.finishedAt) < 24 * 3_600_000);
  if (!thread.youtubeRestUntil || !waits || !goesOn) return null;
  return (
    <p className="story-note note-row">
      Ролики на YouTube панель ищет, но скачать их серверу YouTube сейчас не даёт. Панель попробует снова в {new Date(thread.youtubeRestUntil).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}. Текст можно писать и без клипа, а клип дать своим файлом: «Свой ролик».
    </p>
  );
}

function Running({ thread, onChange }: { thread: ThreadDetail; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  if (!RUNNING.has(thread.status)) return null;
  const minutes = thread.startedAt ? Math.floor((Date.now() - Date.parse(thread.startedAt)) / 60_000) : null;
  return (
    <div className="all-clips" role="status">
      <button type="button" className="btn" disabled={busy} title="Найденные герои останутся." onClick={() => void ask(() => stopThread(thread.id))}>
        Остановить нить
      </button>
      <span className="story-note">
        {minutes === null ? 'Ждёт очереди: читается пост или заняты другие нити, ищут не больше трёх сразу.' : `Идёт ${minutes} мин. Раунд поиска занимает около трёх минут, клипы ещё несколько, весь срок 40 минут.`}
      </span>
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/** Back to the post the thread began with. A thread from a pasted link may have nothing but the link. */
function SourcePost({ thread }: { thread: ThreadDetail }) {
  if (thread.sourcePostId) {
    const postId = thread.sourcePostId;
    return (
      <button type="button" className="btn" title="Пост, по которому найдены эти герои" onClick={() => go(['hit', postId], { stay: true })}>
        К исходному посту
      </button>
    );
  }
  if (!thread.sourceUrl) return null;
  return (
    <a className="btn" href={thread.sourceUrl} target="_blank" rel="noreferrer">
      Исходный пост в X
    </a>
  );
}

function Detail({ id, hero }: { id: number; hero: number | null }) {
  const [logOpen, setLogOpen] = useState(false);
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const newest = useNewest();
  const load = useCallback(() => {
    const stillNewest = newest();
    return fetchThread(id)
      .then((t) => {
        if (!stillNewest()) return;
        setThread(t);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить нить.'));
  }, [id, newest]);
  useEffect(() => void load(), [load]);
  // A running thread changes by itself, a post being written changes by the second.
  useRefresh(load, thread?.candidates.some(isMoving) ?? false, thread !== null && !RUNNING.has(thread.status) ? 60_000 : 5_000);
  const openHero = (heroId: number) => go(['threads', id, heroId]);

  if (error && !thread) return <p className="empty">Нить не загрузилась. {error}</p>;
  if (!thread) return <Loading text="Загружаю нить…" />;

  const accepted = thread.candidates.filter((c) => c.status === 'accepted');
  const undecided = thread.candidates.filter((c) => c.status === 'manual');
  const others = [...undecided, ...thread.candidates.filter((c) => c.status === 'rejected')];
  const at = accepted.findIndex((c) => c.id === hero);
  if (at >= 0) {
    return (
      <HeroDetail
        key={accepted[at]!.id}
        c={accepted[at]!}
        back="К героям нити"
        onBack={() => go(['threads', id])}
        onChange={load}
        onStep={accepted.length > 1 ? (by) => go(['threads', id, accepted[(at + by + accepted.length) % accepted.length]!.id], { replace: true }) : undefined}
        extra={
          <>
            <SourcePost thread={thread} />
            <span className="links-label">
              герой {at + 1} из {accepted.length} · нить {thread.id}
              {thread.plot && ` · ${thread.plot.plot}`}
            </span>
          </>
        }
      />
    );
  }

  return (
    <section>
      <div className="thread-head">
        <button type="button" className="btn" onClick={() => go(['threads'])}>
          К списку нитей
        </button>
        <SourcePost thread={thread} />
        <button type="button" className="btn" onClick={() => setLogOpen(true)}>
          Ход поиска
        </button>
        {logOpen && <ThreadLog id={id} onClose={() => setLogOpen(false)} />}
        <span className={`state state-thread-${thread.status}`}>{STATUS[thread.status]}</span>
        <span className="links-label">
          нить {thread.id} · раунд {thread.round} из 3 · годных героев {accepted.length}
          {thread.spentUsd !== null && <span title="В пересчёте на цены API: поиск, клипы и тексты этой нити. Деньги по подписке не списываются, тратится её лимит."> · подписка ≈ ${thread.spentUsd.toFixed(2).replace('.', ',')}</span>}
        </span>
      </div>
      {thread.error && <p className="run-note is-error">{thread.error}</p>}
      <Running thread={thread} onChange={load} />
      <YouTubeRests thread={thread} />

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
          {thread.searched.some((s) => s !== thread.plot!.plot) && (
            <>
              <dt>Искали</dt>
              <dd>{thread.searched.filter((s, i, all) => s !== all[i - 1]).map((s, i) => `${i + 1}: ${s}`).join(' → ')}</dd>
            </>
          )}
        </dl>
      )}

      {accepted.length > 0 ? (
        <>
          <StylePicker />
          <AllClips thread={thread} onChange={load} />
          <div className="grid">
            {accepted.map((c) => (
              <Hero key={c.id} c={c} onChange={load} onOpenPost={() => openHero(c.id)} onRead={() => openHero(c.id)} />
            ))}
          </div>
        </>
      ) : (
        <p className="empty">
          {RUNNING.has(thread.status) ? 'Годных героев пока нет, поиск продолжается.' : 'Годных героев не найдено.'}
        </p>
      )}

      {others.length > 0 && (
        <details className="rejected" open={undecided.length > 0 && accepted.length === 0 && !RUNNING.has(thread.status) ? true : undefined}>
          <summary>
            {undecided.length > 0 && <b>Решать вам: {undecided.length}. </b>}
            Не прошли отсев: {others.length - undecided.length}
          </summary>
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
                <TakeHero c={c} onChange={load} />
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

/** The list of threads and, when one is opened, its heroes. */
export function Threads({ open, hero }: { open: number | null; hero: number | null }) {
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    return fetchThreads()
      .then((t) => {
        setThreads(t);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить нити.'));
  }, []);
  useEffect(() => void load(), [load]);
  // Not while nobody is looking: a tab left open for the night asked the server six thousand times.
  useRefresh(load, false);

  if (open !== null) return <Detail key={open} id={open} hero={hero} />;
  if (error) return <p className="empty">Нити не загрузились. {error}</p>;
  if (!threads) return <Loading text="Загружаю нити…" />;
  if (threads.length === 0) {
    return <p className="empty">Нитей пока нет. Запустите первую кнопкой «+ Похожий сюжет» на карточке залёта.</p>;
  }

  return (
    <div className="rows">
      {threads.map((t) => (
        <div key={t.id} className="row is-link" onClick={opensCard(() => go(['threads', t.id]))}>
          <div className="row-main">
            <span className={`state state-thread-${t.status}`}>{STATUS[t.status]}</span>
            <span className="row-name">{t.plot ?? 'сюжет ещё не разобран'}</span>
          </div>
          <p className="row-hint">
            {t.heroName ? `${t.heroName}: ` : ''}
            {t.sourceText ?? 'нить по ссылке'}
          </p>
          <p className="row-meta">
            нить {t.id} · создана {agoLabel(t.createdAt)} · раунд {t.round} · годных {t.accepted} из найденных {t.found}
            {t.error && ` · ${t.error}`}
          </p>
          <div className="row-actions">
            <button type="button" className="btn" onClick={() => go(['threads', t.id])}>
              Открыть
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
