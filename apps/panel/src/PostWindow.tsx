import { agoLabel, compactNumber, MINOR_BLOCK_REASON } from '@xdao/shared';
import { useEffect, useRef, useState } from 'react';
import { Shot, Story, type AnyCard, type RunState } from './Card';
import { gainLabel, gainShare, spanLabel } from './Metrics';
import { ToVideo } from './Videos';

const viewsOf = (card: AnyCard) => (card.views === null ? '—' : compactNumber(card.views));

/** Why there is no retelling yet. Only hits are retold, so nothing is promised for the rest. */
function noRetelling(card: AnyCard): string {
  if (card.blockedReason === MINOR_BLOCK_REASON) return 'Пересказ не делается: по этому посту нить закрыта.';
  if ('state' in card && card.state !== 'hit') return 'Пересказ делается только для залётов. Текст поста ниже.';
  // The server ends a text it has only the beginning of with "…"; such a post is not retold.
  if (card.text.endsWith('…')) return 'Пересказа пока нет: пришло только начало поста. Целиком он открывается кнопкой «Открыть в X».';
  return 'Пересказ готовится, обычно это до 15 минут.';
}

/** How many posts of the same category to offer. */
const SIMILAR = 3;

/** X's own player for a post; it is loaded only after a click. */
const playerUrl = (postId: string) => `https://platform.twitter.com/embed/Tweet.html?id=${encodeURIComponent(postId)}&theme=dark&dnt=true&lang=ru`;

interface Props {
  /** Posts to leaf through, in the order of the feed. */
  cards: AnyCard[];
  all: AnyCard[];
  postId: string;
  run: RunState | null;
  onSelect: (postId: string) => void;
  onClose: () => void;
  onRun: (postId: string) => void;
  onThread: (threadId: number) => void;
}

function Media({ card }: { card: AnyCard }) {
  const [playing, setPlaying] = useState(false);
  if (playing) {
    return <iframe className="window-player" src={playerUrl(card.postId)} title={`Пост @${card.author}`} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />;
  }
  return <Shot card={card} onClick={() => setPlaying(true)} label="Показать пост с видео" />;
}

export function PostWindow({ cards, all, postId, run, onSelect, onClose, onRun, onThread }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const index = cards.findIndex((c) => c.postId === postId);
  // A post picked among the similar ones may be outside the chosen category.
  const card = cards[index] ?? all.find((c) => c.postId === postId);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  // The post has left the feed (it is older than the window now).
  useEffect(() => {
    if (!card) onClose();
  }, [card, onClose]);

  if (!card) return null;

  const step = (by: number) => {
    const next = cards[index + by];
    if (index >= 0 && next) onSelect(next.postId);
  };
  const similar = card.category ? all.filter((c) => c.postId !== card.postId && c.category?.slug === card.category?.slug).slice(0, SIMILAR) : [];
  const { hero, story } = card;

  return (
    <dialog
      ref={dialog}
      className="window"
      aria-label={`Пост @${card.author}`}
      onClose={onClose}
      onClick={(e) => {
        // A click on the dimmed background lands on the dialog itself.
        if (e.target === dialog.current) dialog.current?.close();
      }}
      onKeyDown={(e) => {
        // Alt+Left is the browser's "back", Ctrl and Shift with arrows select text.
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'ArrowLeft') step(-1);
        if (e.key === 'ArrowRight') step(1);
      }}
    >
      <div className="window-body">
        <header className="window-head">
          <span>Пост в X · @{card.author}</span>
          <span className="window-nav">
            {index >= 0 && `${index + 1} / ${cards.length}`}
            <button type="button" className="btn" aria-label="Предыдущий пост" disabled={index <= 0} onClick={() => step(-1)}>
              ‹
            </button>
            <button type="button" className="btn" aria-label="Следующий пост" disabled={index < 0 || index >= cards.length - 1} onClick={() => step(1)}>
              ›
            </button>
            <button type="button" className="btn" aria-label="Закрыть" onClick={() => dialog.current?.close()}>
              ×
            </button>
          </span>
        </header>

        <div className="window-cols">
          <div>
            <Media key={card.postId} card={card} />
            <dl className="window-numbers">
              <div>
                <dt>Просмотры</dt>
                <dd>{viewsOf(card)}</dd>
              </div>
              <div>
                <dt>Темп</dt>
                <dd>{card.tempoPerHour === null ? '—' : `+${compactNumber(card.tempoPerHour)}/ч`}</dd>
              </div>
              <div>
                <dt>{card.gain ? `Рост ${spanLabel(card.gain.hours)}` : 'Рост'}</dt>
                <dd>
                  {gainLabel(card)}
                  {gainShare(card) && <small> {gainShare(card)}</small>}
                </dd>
              </div>
              <div>
                <dt>Повторы</dt>
                <dd>{card.repeats}</dd>
              </div>
              <div>
                <dt>Нити</dt>
                <dd>{card.continuations}</dd>
              </div>
            </dl>
            <p className="byline">
              {new Date(card.postedAt).toLocaleString('ru-RU')} · {agoLabel(card.postedAt)}
              {card.measuredAt && <> · просмотры на {new Date(card.measuredAt).toLocaleString('ru-RU')}</>}
            </p>
          </div>

          <div>
            <div className="card-part">
              <span className="foot-label">Герой</span>
              <h2>{hero?.name ?? 'Герой не определён'}</h2>
              <p className="descriptor">
                {card.category?.name}
                {hero?.descriptor && ` · ${hero.descriptor}`}
                {hero && hero.birthYear !== null && !hero.descriptor?.includes(String(hero.birthYear)) && ` (род. ${hero.birthYear})`}
                {hero?.hasWiki && <span className="wiki">wiki</span>}
              </p>
            </div>

            <div className="card-part">
              <span className="foot-label">О чём история</span>
              {card.retelling ? (
                <p className="window-text">{card.retelling}</p>
              ) : (
                <p className="story-note">{noRetelling(card)}</p>
              )}
            </div>

            <div className="card-part">
              <span className="foot-label">Нить искала</span>
              <Story story={story} />
            </div>

            <details key={card.postId} className="window-original">
              <summary>Текст поста</summary>
              <p className="window-text">{card.text || 'В посте нет текста.'}</p>
            </details>

            <div className="post-buttons">
              {story && (
                <button type="button" className="btn btn-solid" onClick={() => onThread(story.threadId)}>
                  Открыть нить
                </button>
              )}
              <button type="button" className={story ? 'btn' : 'btn btn-solid'} disabled={!card.canContinue || run?.kind === 'busy'} onClick={() => onRun(card.postId)}>
                {story ? 'Найти ещё' : '+ Похожий сюжет'}
              </button>
              <a className="btn" href={card.url} target="_blank" rel="noreferrer">
                Открыть в X
              </a>
              {card.media?.kind === 'video' && <ToVideo key={card.postId} from={{ url: card.url }} />}
            </div>
            {card.blockedReason && <p className="run-note is-error">{card.blockedReason}</p>}
            {run && (
              <p className={`run-note is-${run.kind}`} role="status">
                {run.text}
              </p>
            )}

            {similar.length > 0 && (
              <div className="card-part">
                <span className="foot-label">Посты той же категории</span>
                <ul className="window-similar">
                  {similar.map((c) => (
                    <li key={c.postId}>
                      <button type="button" onClick={() => onSelect(c.postId)}>
                        {c.media ? <img src={c.media.url} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="window-noimg" aria-hidden="true" />}
                        <span>
                          <b>{c.hero?.name ?? 'Герой не определён'}</b>
                          {viewsOf(c)} · @{c.author}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
