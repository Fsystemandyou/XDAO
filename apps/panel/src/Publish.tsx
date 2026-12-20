import { agoLabel, compactNumber, type PostDraft } from '@xdao/shared';
import { useState } from 'react';
import { CardClip } from './CardClip';
import { tempoLabel } from './Metrics';
import { PagerHead, usePager } from './Pager';
import { Warning } from './Posts';
import { clipUrl, ComposeLink, posterUrl, useCopy } from './Threads';

interface Props {
  posts: PostDraft[];
  grows: (p: PostDraft) => boolean;
  busy: boolean;
  onOpen: (id: number) => void;
  onHide: (id: number) => void;
  /** What the server refused, or null. */
  onPosted: (id: number, url?: string) => Promise<string | null>;
}

/** Ready posts one after another: the clip, the text with X, the mark. After the mark the next one is on the screen. */
export function Publish(props: Props) {
  const { post, index, step } = usePager(props.posts);
  if (!post) return null;
  return (
    <section className="shoot">
      <PagerHead index={index} total={props.posts.length} step={step} label={`нить ${post.threadId} · ${agoLabel(post.createdAt)}`}>
        <button type="button" className="quiet-btn" title="Пост не удаляется: его можно вернуть из «убранных»." onClick={() => props.onHide(post.hero.id)}>
          Убрать
        </button>
      </PagerHead>
      <One key={post.hero.id} {...props} post={post} />
    </section>
  );
}

function One({ post, grows, busy, onOpen, onPosted }: Props & { post: PostDraft }) {
  const { hero, topic } = post;
  const { copied, copy } = useCopy(hero.postText!);
  const [link, setLink] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <div className="shoot-body">
      <div>
        <h2>{hero.name}</h2>
        <CardClip className="post-video" src={clipUrl(hero)} poster={posterUrl(hero)} seconds={hero.clip!.file.durationS} />
        <div className="facts">
          <span className="fact fact-ours">факты сверены</span>
          <span className={grows(post) ? 'fact fact-ours' : 'fact fact-quiet'}>{grows(post) ? `тема растёт: ${tempoLabel(topic!)}/ч` : 'тема уже не растёт'}</span>
          {topic?.views != null && <span className="fact fact-quiet">у темы {compactNumber(topic.views)} просмотров</span>}
          <Warning post={post} />
        </div>
        <button type="button" className="quiet-btn" onClick={() => onOpen(hero.id)}>
          Открыть героя
        </button>
      </div>
      <ol className="publish-steps">
        <li>
          <span className="foot-label">Клип</span>
          <a className={saved ? 'btn' : 'btn btn-solid'} href={`${clipUrl(hero)}&download=1`} download onClick={() => setSaved(true)}>
            {saved ? 'Скачать ещё раз' : 'Скачать клип'}
          </a>
        </li>
        <li>
          <span className="foot-label">Текст</span>
          <p className="post post-lines">{hero.postText}</p>
          <div className="post-actions">
            <button type="button" className="btn" onClick={() => copy(hero.postText!)}>
              {copied === 'yes' ? 'Скопировано' : 'Скопировать'}
            </button>
            <ComposeLink text={hero.postText!} />
          </div>
          {copied === 'failed' && <p className="run-note is-error">Браузер не дал скопировать. Выделите текст вручную.</p>}
          <p className="story-note">В X текст встанет сам, клип прикрепите из загрузок.</p>
        </li>
        <li>
          <span className="foot-label">Отметка</span>
          <form
            className="posted-form"
            onSubmit={(e) => {
              e.preventDefault();
              void onPosted(hero.id, link.trim() || undefined).then(setProblem);
            }}
          >
            <input value={link} placeholder="Ссылка на ваш пост в X" aria-label="Ссылка на ваш пост в X" spellCheck={false} onChange={(e) => setLink(e.target.value)} />
            <button type="submit" className="btn btn-solid" disabled={busy}>
              {link.trim() ? 'Запостил, дальше' : 'Запостил, без ссылки'}
            </button>
          </form>
          {problem ? <p className="run-note is-error">{problem}</p> : <p className="story-note">По ссылке панель сама будет смотреть, сколько пост набрал, и покажет это в аналитике.</p>}
        </li>
      </ol>
    </div>
  );
}
