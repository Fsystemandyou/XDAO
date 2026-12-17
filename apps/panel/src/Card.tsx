import { ageLabel, agoLabel, compactNumber, hoursAgo, initials, isStale, type CardStory, type FeedCard, type FreshCard, type FreshState } from '@xdao/shared';
import { useState } from 'react';
import { opensCard } from './motion';

/** A hit, or a post from the "новые" tab, which may have no view count and says when it came in. */
export type AnyCard = FeedCard | FreshCard;

export interface RunState {
  kind: 'busy' | 'ok' | 'error';
  text: string;
}

/** Tiny line of view counts over time. Decorative next to the tempo number, so hidden from screen readers. */
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const w = 44;
  const h = 14;
  const min = Math.min(...values);
  const span = Math.max(1, Math.max(...values) - min);
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 1 - ((v - min) / span) * (h - 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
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
}

export function Card({ card, run, onRun, onOpen, onThread, more = [], isNew = false, soon = null }: Props) {
  const tone = card.category?.tone ?? 'cool';
  // A stopped thread gave nothing to open: offer a new search instead.
  const thread = card.story && card.story.threadStatus !== 'failed' ? card.story : null;
  const stale = isStale(card.measuredAt, new Date());

  return (
    <article className="card feed-card" onClick={opensCard(() => onOpen(card.postId))}>
      <div className="shot-box">
        <Shot card={card} onClick={() => onOpen(card.postId)} label={`Открыть пост: ${card.hero?.name ?? '@' + card.author}`} />
        <p className="shot-views">
          <strong>{card.views === null ? '—' : compactNumber(card.views)}</strong> просм.
        </p>
        {card.tempoPerHour !== null && (
          <p className="shot-tempo">
            темп +{compactNumber(card.tempoPerHour)}/ч
            <Spark values={card.spark} />
          </p>
        )}
      </div>

      <div className="who">
        <h2>{card.hero?.name ?? 'Герой не определён'}</h2>
        {card.category && <span className={`tag tone-${tone}`}>{card.category.name}</span>}
      </div>
      <p className="post">{card.text}</p>

      <p className="byline">
        @{card.author} · {agoLabel(card.postedAt)}
        {card.measuredAt && (
          <span className={stale ? 'measured is-stale' : 'measured'} title={stale ? 'Просмотры давно не обновлялись, сейчас их может быть больше.' : undefined}>
            {' '}
            · замер {hoursAgo(card.measuredAt) < 1 ? 'свежий' : `${ageLabel(hoursAgo(card.measuredAt))} назад`}
          </span>
        )}
      </p>
      {isNew && (
        <div className="facts">
          <span className="fact fact-ours">новый залёт</span>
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
        <div className="post-buttons">
          <button type="button" className="btn" onClick={() => onOpen(card.postId)}>
            О чём история
          </button>
          {thread ? (
            <button type="button" className="btn btn-solid" onClick={() => onThread(thread.threadId)}>
              Открыть нить
            </button>
          ) : (
            <button type="button" className="btn" title="Поиск героев и клипов: 10–15 минут. Расход подписки по ценам API примерно $0,5–2." disabled={!card.canContinue || run?.kind === 'busy'} onClick={() => onRun(card.postId)}>
              + Похожий сюжет
            </button>
          )}
        </div>
        {card.blockedReason && <p className="run-note is-error">{card.blockedReason}</p>}
        {run && (
          <p className={`run-note is-${run.kind}`} role="status">
            {run.text}
          </p>
        )}
      </footer>
    </article>
  );
}
