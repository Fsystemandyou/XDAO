import { agoLabel, countWord, type PostDraft, type PostsResponse } from '@xdao/shared';
import { useState } from 'react';
import { PagerHead, usePager } from './Pager';
import { Videos } from './Recorder';
import { FindClip } from './Writing';

const hm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Whether YouTube gives videos to the server now, and how many heroes wait for it. */
export function YouTubeLine({ youtube, toRecord }: { youtube: PostsResponse['youtube']; toRecord: number }) {
  const { state, until, withoutLinks } = youtube;
  if (state === 'off' && toRecord + withoutLinks === 0) return null;
  return (
    <p className="story-note queue-note" role="status">
      {state !== 'off' && <span className={state === 'works' ? 'fact fact-ours' : 'fact fact-warn'}>{state === 'works' ? 'YouTube отвечает' : state === 'rests' ? `YouTube отказывает, пауза до ${until ? hm(until) : '…'}` : 'YouTube отказывал, панель пробует снова'}</span>}{' '}
      {toRecord > 0 && (state === 'off' ? `Ролики найдены, осталось снять: ${toRecord}. ` : `Можно снять самим: ${toRecord}. `)}
      {withoutLinks > 0 && `Ещё ${withoutLinks} ${countWord(withoutLinks, ['герой', 'героя', 'героев'])} без ссылок: ${state === 'rests' ? 'после паузы панель соберёт их сама.' : 'панель собирает их по одному.'}`}
    </p>
  );
}

/**
 * Heroes without a clip, one after another: what the story is, which videos to take it from, and the recorder.
 * A hero whose clip is on its way leaves the list, and the next one stands in his place.
 */
export function Shoot({ posts, onChange, onOpen, onHide }: { posts: PostDraft[]; onChange: () => void; onOpen: (id: number) => void; onHide: (id: number) => void }) {
  const [recording, setRecording] = useState(false);
  const { post, index, step } = usePager(posts, recording);
  if (!post) return null;
  const { hero } = post;
  return (
    <section className="shoot">
      <PagerHead index={index} total={posts.length} step={step} label={`нить ${post.threadId} · ${agoLabel(post.createdAt)}`}>
        <button type="button" className="quiet-btn" title="Герой не удаляется: его можно вернуть из «убранных»." onClick={() => onHide(hero.id)}>
          Не нужен
        </button>
      </PagerHead>
      <div className="shoot-body">
        <div>
          <h2>{hero.name}</h2>
          <p className="post">{hero.story}</p>
          {hero.counterpart && <p className="row-meta">вторая сторона: {hero.counterpart}</p>}
          {hero.postText ? (
            <>
              <span className="foot-label">Текст уже готов, клип должен подойти к нему</span>
              <p className="post post-lines">{hero.postText}</p>
            </>
          ) : (
            <p className="story-note">Текста ещё нет: когда клип будет готов, герой появится в списке «написать».</p>
          )}
          <button type="button" className="quiet-btn" onClick={() => onOpen(hero.id)}>
            Открыть героя
          </button>
        </div>
        <div>
          <Videos key={hero.id} c={hero} onChange={onChange} onOpen={setRecording} />
          <div className="clip-actions">
            <FindClip key={`find-${hero.id}`} c={hero} onChange={onChange} onOpen={setRecording} />
          </div>
        </div>
      </div>
    </section>
  );
}
