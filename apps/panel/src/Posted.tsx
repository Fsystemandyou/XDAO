import { ageLabel, compactNumber, countWord, hoursAgo, type AlreadyPosted } from '@xdao/shared';
import { useState } from 'react';
import { sayOtherStory } from './api';
import { useKept } from './kept';

const TITLE: Record<AlreadyPosted['by'], string> = { this: 'Запощено', own: 'Вы уже постили', hero: 'Вы уже постили', thread: 'Всё запощено', other: 'Уже есть в X' };

function words(p: AlreadyPosted): string {
  const who = p.author ? `@${p.author}` : null;
  const facts = [who, p.views === null ? null : `${compactNumber(p.views)} просмотров`, p.at ? `${ageLabel(hoursAgo(p.at))} назад` : null].filter(Boolean).join(' · ');
  const what = { this: 'Этот текст уже вышел.', own: 'Эта история уже выходила у вас.', hero: 'Об этом герое у вас уже был пост.', thread: 'Все герои этой нити уже вышли.', other: 'Эту же историю уже рассказали.' }[p.by];
  return [what, facts && `${facts}.`, p.count > 1 && `Всего таких постов ${p.count}.`].filter(Boolean).join(' ');
}

/**
 * Lies over the whole card: the story is out, do not post it again. The panel can be wrong about what is "the same
 * story", so a press shows the card; which cards were opened this browser remembers.
 */
export function PostedCover({ posted, id, candidateId, onChange }: { posted: AlreadyPosted | null; /** Names the card among all others. */ id: string; /** A hero's card: the operator can say that the story is another one. */ candidateId?: number; onChange?: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useKept('posted-shown', '');
  const key = `${id}:${posted?.by}`;
  const open = shown.split(',').includes(key);
  if (!posted) return null;
  // The last 200 are enough: cards older than that have left the screen.
  const toggle = () => setShown((open ? shown.split(',').filter((k) => k !== key) : [...shown.split(',').filter(Boolean), key]).slice(-200).join(','));
  if (open) {
    return (
      <button type="button" className="fact fact-alert posted-mark" title="Закрыть карточку снова" onClick={toggle}>
        {TITLE[posted.by].toLowerCase()}
      </button>
    );
  }
  return (
    <div className="posted-cover" role="note" onClick={(e) => e.stopPropagation()}>
      <strong>{TITLE[posted.by]}</strong>
      <p>{words(posted)}</p>
      <div className="post-buttons">
        {posted.url && (
          <a className="btn" href={posted.url} target="_blank" rel="noreferrer">
            Посмотреть пост
          </a>
        )}
        <button type="button" className="btn" onClick={toggle}>
          Показать карточку
        </button>
        {candidateId !== undefined && posted.url && (
          <button
            type="button"
            className="btn"
            title="Плашка исчезнет у всех, и эти посты больше не будут считаться той же историей."
            onClick={() =>
              void sayOtherStory(candidateId)
                .then((refusal) => (refusal ? setProblem(refusal) : onChange?.()))
                .catch(() => setProblem('Сервер панели не отвечает.'))
            }
          >
            Это другая история
          </button>
        )}
      </div>
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/** The same word at the head of an open window, where nothing may be covered. */
export function PostedStrip({ posted }: { posted: AlreadyPosted | null }) {
  if (!posted) return null;
  return (
    <p className="posted-strip" role="note">
      <strong>{TITLE[posted.by]}</strong> {words(posted)}{' '}
      {posted.url && (
        <a href={posted.url} target="_blank" rel="noreferrer">
          Посмотреть пост
        </a>
      )}
    </p>
  );
}

/** "3 поста" of one hero's story for a row of a list. */
export const postedWord = (p: AlreadyPosted) => (p.by === 'other' ? `уже в X: ${p.count} ${countWord(p.count, ['пост', 'поста', 'постов'])}` : TITLE[p.by].toLowerCase());
