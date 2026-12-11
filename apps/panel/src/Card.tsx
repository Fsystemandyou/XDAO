import { agoLabel, compactNumber, initials, type CardStory, type FeedCard } from '@xdao/shared';
import { useState } from 'react';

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

const THREAD_NOTE: Record<CardStory['threadStatus'], string> = {
  queued: 'Нить в очереди, разбор сюжета скоро начнётся.',
  analyzing: 'Разбираю сюжет…',
  searching: 'Сюжет разобран. Поиск героев появится в следующем обновлении.',
  filtering: 'Идёт отсев найденных героев.',
  clipping: 'Идёт поиск клипов.',
  done: 'Нить завершена.',
  partial: 'Нить завершена по таймеру, найдено не всё.',
  failed: 'Нить остановлена.',
};

/** What the latest thread found out about the post's plot. */
function Story({ story }: { story: CardStory | null }) {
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

interface Props {
  card: FeedCard;
  run: RunState | null;
  onRun: (postId: string) => void;
}

export function Card({ card, run, onRun }: Props) {
  const [open, setOpen] = useState(false);
  const name = card.hero?.name ?? 'Герой не определён';
  const tone = card.category?.tone ?? 'cool';

  return (
    <article className="card">
      <header className="card-head">
        {card.hero?.imageUrl ? (
          <img className="avatar" src={card.hero.imageUrl} alt="" loading="lazy" />
        ) : (
          <span className="avatar avatar-blank" aria-hidden="true">
            {card.hero ? initials(card.hero.name) : '?'}
          </span>
        )}
        <div className="who">
          <h2>{name}</h2>
          {card.category && <span className={`tag tone-${tone}`}>{card.category.name}</span>}
        </div>
        <a className="reach" href={card.url} target="_blank" rel="noreferrer" title="Открыть пост в X">
          <strong>{compactNumber(card.views)}</strong>
          <span>просмотров</span>
        </a>
      </header>

      {card.hero && (card.hero.descriptor || card.hero.hasWiki || card.hero.birthYear !== null) && (
        <p className="descriptor">
          {card.hero.descriptor}
          {card.hero.birthYear !== null && !card.hero.descriptor?.includes(String(card.hero.birthYear)) && (
            <> (род. {card.hero.birthYear})</>
          )}
          {card.hero.hasWiki && <span className="wiki">wiki</span>}
        </p>
      )}

      <div className="facts">
        {card.tempoPerHour !== null && (
          <span className="fact">
            темп +{compactNumber(card.tempoPerHour)}/ч
            <Spark values={card.spark} />
          </span>
        )}
        {card.continuations > 0 && (
          <span className="fact fact-ours">
            продолжений {card.continuations}
            {card.bestContinuationViews !== null && <> · лучшее {compactNumber(card.bestContinuationViews)}</>}
          </span>
        )}
        {card.repeats > 0 && <span className="fact fact-quiet">повторов {card.repeats}</span>}
      </div>

      <p className="byline">
        @{card.author} · {agoLabel(card.postedAt)}
      </p>
      <p className={open ? 'post is-open' : 'post'}>{card.text}</p>

      <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? 'Свернуть' : 'О чём история'}
      </button>
      {open && <Story story={card.story} />}

      <footer className="card-foot">
        <span className="foot-label">Новый поиск</span>
        <button
          type="button"
          className="btn btn-wide"
          disabled={!card.canContinue || run?.kind === 'busy'}
          onClick={() => onRun(card.postId)}
        >
          + Похожий сюжет
        </button>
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
