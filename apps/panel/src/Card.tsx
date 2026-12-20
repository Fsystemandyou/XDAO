import { ageLabel, agoLabel, compactNumber, countWord, hoursAgo, initials, isStale, MINOR_BLOCK_REASON, type AlreadyPosted, type CardStory, type FeedCard, type FreshCard, type FreshState } from '@xdao/shared';
import { useEffect, useState } from 'react';
import { Metrics } from './Metrics';
import { opensCard } from './motion';
import { PostedCover } from './Posted';

/** A hit, or a post from the "новые" tab, which may have no view count and says when it came in. */
export type AnyCard = FeedCard | FreshCard;

export interface RunState {
  kind: 'busy' | 'ok' | 'error';
  text: string;
}

const STATE_NOTE: Record<FreshState, string> = {
  hit: 'залёт',
  low: 'просмотров мало',
  old: 'пост старый',
  unmeasured: 'без замера',
};

const THREAD_NOTE: Record<CardStory['threadStatus'], string> = {
  queued: 'Нить в очереди, разбор сюжета скоро начнётся.',
  analyzing: 'Разбираю сюжет…',
  searching: 'Сюжет разобран, идёт поиск героев.',
  filtering: 'Идёт отсев найденных героев.',
  clipping: 'Идёт поиск клипов.',
  done: 'Нить завершена.',
  partial: 'Нить завершена по таймеру, найдено не всё.',
  failed: 'Нить остановлена.',
};

/** The steps of a thread that is still going, as the card names them. */
const STEP: Partial<Record<CardStory['threadStatus'], string>> = {
  queued: 'нить в очереди',
  analyzing: 'разбираю сюжет',
  searching: 'ищу героев',
  filtering: 'отсеиваю героев',
  clipping: 'ищу клипы',
};

/** How far a going thread is, how long it has run, how long they usually run, and a way to stop it. */
function ThreadRun({ story, typical, onStop, onLog }: { story: CardStory; typical: { low: number; high: number } | null; onStop?: (threadId: number) => Promise<string | null>; onLog?: (threadId: number) => void }) {
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The first press only asks: a stopped search cannot be taken back.
  useEffect(() => {
    if (!asked) return;
    const t = setTimeout(() => setAsked(false), 5000);
    return () => clearTimeout(t);
  }, [asked]);
  const step = STEP[story.threadStatus];
  if (!step) return null;
  const minutes = story.startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(story.startedAt)) / 60_000)) : null;
  const stop = async () => {
    if (!onStop) return;
    if (!asked) return setAsked(true);
    setBusy(true);
    setProblem(await onStop(story.threadId).catch(() => 'Сервер панели не отвечает.'));
    setBusy(false);
    setAsked(false);
  };
  return (
    <div className="facts thread-run" role="status">
      <span className="fact fact-warn">
        {step}
        {minutes !== null && <> · идёт {minutes} мин</>}
      </span>
      {typical && <span className="fact fact-quiet" title="Так долго шла половина последних завершённых нитей.">обычно {typical.low}–{typical.high} мин</span>}
      {onLog && (
        <button type="button" className="fact why-btn" onClick={() => onLog(story.threadId)}>
          ход поиска
        </button>
      )}
      {onStop && (
        <button type="button" className={asked ? 'fact fact-alert why-btn' : 'fact fact-quiet why-btn'} disabled={busy} title="Найденные герои останутся." onClick={() => void stop()}>
          {busy ? 'останавливаю…' : asked ? 'точно остановить?' : 'остановить'}
        </button>
      )}
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/** What the latest thread found out about the post's plot. */
export function Story({ story }: { story: CardStory | null }) {
  if (!story) {
    return <p className="story-note">Разбор сюжета, типа шока и противника появится после запуска нити.</p>;
  }
  return (
    <div className="story-note">
      {story.plot && (
        <dl className="story">
          <dt>Сюжет</dt>
          <dd>{story.plot}</dd>
          {story.shockType && (
            <>
              <dt>Шок</dt>
              <dd>{story.shockType}</dd>
            </>
          )}
          {story.antagonist && (
            <>
              <dt>Противник</dt>
              <dd>{story.antagonist}</dd>
            </>
          )}
        </dl>
      )}
      <p>
        {THREAD_NOTE[story.threadStatus]}
        {story.threadError && ` ${story.threadError}`}
      </p>
    </div>
  );
}

/** The post's picture with the numbers on it. Without a picture: the hero's photo, then their initials. */
export function Shot({ card, onClick, label }: { card: AnyCard; onClick: () => void; label: string }) {
  const [broken, setBroken] = useState(false);
  const src = card.media?.url ?? card.hero?.imageUrl ?? null;
  return (
    <button type="button" className="shot" onClick={onClick} aria-label={label}>
      {src && !broken ? (
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        <span className="shot-none" aria-hidden="true">
          {card.hero ? initials(card.hero.name) : 'без картинки'}
        </span>
      )}
      {card.media?.kind === 'video' && (
        <span className="shot-play" aria-hidden="true">
          ▶
        </span>
      )}
    </button>
  );
}

/** Every hero the thread found is out already: nothing of this plot is left to post. */
const usedUp = ({ story }: AnyCard): AlreadyPosted | null =>
  story && story.heroes > 0 && story.posted >= story.heroes ? { by: 'thread', at: null, url: null, author: null, views: null, count: story.posted } : null;

/** "в 3 раза", "в 12 раз", "в 2,4 раза". */
const timesWord = (n: number) => (Number.isInteger(n) ? countWord(n, ['раз', 'раза', 'раз']) : 'раза');

interface Props {
  card: AnyCard;
  run: RunState | null;
  onRun: (postId: string) => void;
  /** Opens the post's window. */
  onOpen: (postId: string) => void;
  onThread: (threadId: number) => void;
  /** Other posts about the same hero, shown in this card. */
  more?: AnyCard[];
  /** Crossed the threshold since the operator last looked. */
  isNew?: boolean;
  /** Hours to the threshold at the present pace. */
  soon?: number | null;
  /** How long threads usually run, for a thread that is going. */
  typical?: { low: number; high: number } | null;
  /** Stops the post's going thread; answers with what went wrong, or null. */
  onStop?: (threadId: number) => Promise<string | null>;
  /** Opens the window with the search as it goes. */
  onLog?: (threadId: number) => void;
}

export function Card({ card, run, onRun, onOpen, onThread, more = [], isNew = false, soon = null, typical = null, onStop, onLog }: Props) {
  const tone = card.category?.tone ?? 'cool';
  // A stopped thread gave nothing to open: offer a new search instead.
  const thread = card.story && card.story.threadStatus !== 'failed' ? card.story : null;
  const stale = isStale(card.measuredAt, new Date());
  const [whyOpen, setWhyOpen] = useState(false);

  return (
    <article className="card feed-card" onClick={opensCard(() => onOpen(card.postId))}>
      <div className="shot-box">
        <Shot card={card} onClick={() => onOpen(card.postId)} label={`Открыть пост: ${card.hero?.name ?? '@' + card.author}`} />
      </div>
      <Metrics n={card} />

      <div className="who">
        <h2>{card.hero?.name ?? 'Герой не определён'}</h2>
        {card.category && <span className={`tag tone-${tone}`}>{card.category.name}</span>}
      </div>
      <p className="post">{card.text}</p>

      <p className="byline">
        @{card.author}
        {card.authorNiche && (
          <span className="niche-of" title={`О чём обычно пишет @${card.author}: ${card.authorNiche.basis}.`}>
            {' '}
            {card.authorNiche.name}
          </span>
        )} · {agoLabel(card.postedAt)}
        {card.measuredAt && (
          <span className={stale ? 'measured is-stale' : 'measured'} title={stale ? 'Просмотры давно не обновлялись, сейчас их может быть больше.' : undefined}>
            {' '}
            · замер {hoursAgo(card.measuredAt) < 1 ? 'свежий' : `${ageLabel(hoursAgo(card.measuredAt))} назад`}
          </span>
        )}
      </p>
      {card.posted && (
        <div className="facts">
          {card.posted.url ? (
            <a className="fact fact-alert" href={card.posted.url} target="_blank" rel="noreferrer">
              вы уже постили об этом герое{card.posted.at && ` · ${agoLabel(card.posted.at)}`} ↗
            </a>
          ) : (
            <span className="fact fact-alert">вы уже постили об этом герое{card.posted.at && ` · ${agoLabel(card.posted.at)}`}</span>
          )}
        </div>
      )}
      {(isNew || card.timesUsual !== null) && (
        <div className="facts">
          {isNew && <span className="fact fact-ours">новый залёт</span>}
          {card.timesUsual !== null && (
            <span className={card.timesUsual >= 5 ? 'fact fact-warn' : 'fact'} title={`Во столько раз больше просмотров, чем обычно набирает пост @${card.author} (середина за месяц).`}>
              {card.timesUsual > 100 ? 'более чем в 100 раз' : `в ${String(card.timesUsual).replace('.', ',')} ${timesWord(card.timesUsual)}`} выше обычного
            </span>
          )}
        </div>
      )}
      {'state' in card && (
        <div className="facts">
          {soon !== null && (
            <span className="fact fact-warn" title="Расчёт по темпу: если он сохранится, пост наберёт порог за это время.">
              скоро залетит: ~{soon} ч
            </span>
          )}
          {hoursAgo(card.receivedAt) < 1 && <span className="fact fact-ours">только что пришёл</span>}
          <span className={card.state === 'hit' ? 'fact fact-warn' : 'fact fact-quiet'}>{STATE_NOTE[card.state]}</span>
          {hoursAgo(card.receivedAt) >= 1 && <span className="fact fact-quiet">пришёл {agoLabel(card.receivedAt)}</span>}
        </div>
      )}
      {card.story && <ThreadRun story={card.story} typical={typical} onStop={onStop} onLog={onLog} />}
      {(card.continuations > 0 || card.repeats > 0) && (
        <div className="facts">
          {card.story && card.story.heroes > 0 && <span className="fact">героев: {card.story.heroes}</span>}
          {card.story && card.story.writing > 0 && <span className="fact fact-warn">пишут: {card.story.writing}</span>}
          {card.story && card.story.written > 0 && <span className="fact">постов: {card.story.written}</span>}
          {card.story && card.story.posted > 0 && <span className="fact fact-ours">запостили: {card.story.posted}</span>}
          {card.continuations > 0 && (
            <span className="fact fact-ours">
              нитей {card.continuations}
              {card.bestContinuationViews !== null && <> · лучшее {compactNumber(card.bestContinuationViews)}</>}
            </span>
          )}
          {card.repeats > 0 && <span className="fact fact-quiet">повторов {card.repeats}</span>}
        </div>
      )}

      {more.length > 0 && (
        <div className="card-more">
          <span className="foot-label">Ещё о герое: {more.length}</span>
          {more.map((m) => (
            <button key={m.postId} type="button" className="link-btn" onClick={() => onOpen(m.postId)}>
              {m.views === null ? '—' : compactNumber(m.views)} · @{m.author} · {agoLabel(m.postedAt)}
            </button>
          ))}
        </div>
      )}

      <footer className="card-foot">
        {card.blockedReason && (
          // The reason is long and the same on many cards: a mark says it, the words come on demand.
          <button
            type="button"
            className={card.blockedReason === MINOR_BLOCK_REASON ? 'fact fact-alert why-btn' : 'fact fact-quiet why-btn'}
            title={card.blockedReason}
            aria-expanded={whyOpen}
            onClick={() => setWhyOpen(!whyOpen)}
          >
            {card.blockedReason === MINOR_BLOCK_REASON ? 'нить закрыта' : 'ещё не размечен'} {whyOpen ? '−' : '?'}
          </button>
        )}
        {card.blockedReason && whyOpen && <p className={card.blockedReason === MINOR_BLOCK_REASON ? 'run-note is-error' : 'run-note'}>{card.blockedReason}</p>}
        <div className="post-buttons">
          <button type="button" className="btn" onClick={() => onOpen(card.postId)}>
            О чём история
          </button>
          {thread ? (
            <button type="button" className="btn btn-solid" onClick={() => onThread(thread.threadId)}>
              Открыть нить
            </button>
          ) : (
            <button type="button" className="btn" title="Поиск героев и клипов. Расход подписки по ценам API примерно $0,5–2." disabled={run?.kind === 'ok' || !card.canContinue || run?.kind === 'busy'} onClick={() => onRun(card.postId)}>
              + Похожий сюжет
            </button>
          )}
        </div>
        {run && (
          <p className={`run-note is-${run.kind}`} role="status">
            {run.text}
          </p>
        )}
      </footer>
      {/* Our post about the same person may have been another story: that is a note, and only a plot used up is covered. */}
      <PostedCover posted={usedUp(card)} id={`post-${card.postId}`} />
    </article>
  );
}
