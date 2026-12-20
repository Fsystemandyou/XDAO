import { agoLabel, ANALYSIS_STEPS, fineNumber, type AccountPost, type Cause, type PeerPost, type PostAnalysis } from '@xdao/shared';
import { useEffect, useState } from 'react';
import { fetchAnalysis } from './api';
import { timesExact } from './Ours';
import { useCopy } from './Threads';

type Going = NonNullable<AccountPost['analysis']>;
export const isGoing = (a: AccountPost['analysis']): boolean => a?.state === 'queued' || a?.state === 'running';

export function AnalysisProgress({ state }: { state: Going }) {
  return (
    <div className="progress" role="status">
      <div className="progress-head">
        {state.state === 'queued' ? 'Разбор в очереди' : ANALYSIS_STEPS[state.step]}
        <span>{state.state === 'queued' ? 'ждёт' : `шаг ${state.step + 1} из ${ANALYSIS_STEPS.length}`}</span>
      </div>
      <div className="progress-bar" aria-hidden="true">
        {ANALYSIS_STEPS.map((s, i) => (
          <i key={s} className={state.state === 'queued' ? undefined : i < state.step ? 'is-done' : i === state.step ? 'is-now' : undefined} />
        ))}
      </div>
      <p className="row-meta">Обычно это от одной до трёх минут. Страницу можно закрыть, разбор сохранится.</p>
    </div>
  );
}

const WHERE: Record<Cause['where'], string> = { text: 'текст', video: 'видео', topic: 'тема', time: 'время', reach: 'показы' };
const SURE: Record<Cause['sure'], string> = { high: 'видно по цифрам', medium: 'похоже на то', guess: 'догадка' };

/** "P2" and "F3" are for the model; the operator reads names. */
function namer(a: PostAnalysis) {
  const peer = new Map(a.peers.map((p) => [p.id, p]));
  const name = (id: string): string | null => {
    if (id === 'VSELF' || id === 'SELF') return 'ваше видео';
    if (/^VP\d+$/.test(id)) return peer.has(id.slice(1)) ? `видео @${peer.get(id.slice(1))!.author}` : null;
    if (/^F\d+$/.test(id)) return `цифра ${id.slice(1)}`;
    const p = peer.get(id);
    return p ? `${p.own ? 'ваш пост' : `@${p.author}`}${p.times === null ? '' : ` ${timesExact(p.times)}`}` : null;
  };
  return { name, text: (s: string) => s.replace(/\b(?:VSELF|VP\d+|P\d+|F\d+)\b/g, (id) => name(id) ?? id) };
}

function Copy({ text, label }: { text: string; label: string }) {
  const { copied, copy } = useCopy(text);
  return (
    <button type="button" className="btn" onClick={() => copy(text)}>
      {copied === 'yes' ? 'Скопировано' : copied === 'failed' ? 'Выделите и скопируйте сами' : label}
    </button>
  );
}

function Peer({ p }: { p: PeerPost }) {
  return (
    <li className="peer">
      <div className="prow-shot">{p.media && <img src={p.media.url} alt="" loading="lazy" referrerPolicy="no-referrer" />}</div>
      <div>
        <p className="row-main">
          <a href={p.url} target="_blank" rel="noreferrer">
            {p.own ? 'Ваш пост' : `@${p.author}`}
          </a>
          <span className={p.side === 'strong' ? 'verdict is-hit' : 'verdict is-low'}>
            {fineNumber(p.views)}
            {p.times !== null && <b>{timesExact(p.times)}</b>}
          </span>
          {p.sameStory && <span className="fact">та же история</span>}
        </p>
        <p className="peer-text">{p.text}</p>
        <p className="row-meta">
          {new Date(p.postedAt).toLocaleDateString('ru-RU')}
          {p.videoS ? ` · видео ${Math.round(p.videoS)} с` : ''}
          {p.likes1k !== null && ` · на тысячу просмотров: лайков ${String(p.likes1k).replace('.', ',')}`}
          {p.reposts1k !== null && `, репостов ${String(p.reposts1k).replace('.', ',')}`}
          {p.why && ` · ${p.why}`}
        </p>
      </div>
    </li>
  );
}

export function Analysis({ postId, at, none }: { postId: string; at: string; none: boolean }) {
  const [data, setData] = useState<PostAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Asked for again when a newer one is ready.
  useEffect(() => {
    if (none) return;
    let here = true;
    fetchAnalysis(postId)
      .then((a) => here && (setData(a), setError(null)))
      .catch((err: unknown) => here && setError(err instanceof Error ? err.message : 'Не удалось загрузить.'));
    return () => {
      here = false;
    };
  }, [postId, at, none]);

  if (error) return <p className="run-note is-error">Разбор не загрузился. {error}</p>;
  if (!data) return none ? <p className="row-hint">Разбор покажет, почему пост набрал столько, найдёт похожие посты у других и предложит вариант сильнее.</p> : null;

  const { name, text } = namer(data);
  const strong = data.peers.filter((p) => p.side === 'strong');
  const weak = data.peers.filter((p) => p.side === 'weak');
  const better = data.better;
  return (
    <div className="analysis">
      <section className="block">
        <h2 className="block-title">Итог</h2>
        <p className="analysis-sum">{text(data.summary)}</p>
        {data.videoNote && <p className="run-note is-warn">{data.videoNote}</p>}
      </section>

      <section className="block">
        <h2 className="block-title">Почему так</h2>
        {data.causes.length === 0 && <p className="empty">Причин, которые подтверждались бы цифрами или похожими постами, не нашлось.</p>}
        <ol className="causes">
          {data.causes.map((c, i) => (
            <li key={i} className={`cause is-${c.effect}`}>
              <p className="row-main">
                <span className="cause-sign">{c.effect === 'plus' ? 'помогло' : 'помешало'}</span>
                <span className="fact">{WHERE[c.where]}</span>
                <span className={`fact fact-quiet`}>{SURE[c.sure]}</span>
              </p>
              <p>{text(c.what)}</p>
              <p className="row-meta">
                опора: {c.evidence.map((id) => name(id) ?? id).join(', ')}
                {c.against.length > 0 && ` · против: ${c.against.map((id) => name(id) ?? id).join(', ')}`}
              </p>
            </li>
          ))}
        </ol>
      </section>

      {better && (
        <section className="block">
          <h2 className="block-title">Вариант сильнее</h2>
          <div className="better">
            <p className="window-text">{better.text}</p>
            <div className="ours-buttons">
              <Copy text={better.text} label="Скопировать текст" />
            </div>
          </div>
          {better.doubts.length > 0 && (
            <div className="run-note is-warn">
              <p>Проверьте перед публикацией: этих чисел или цитат нет в вашем исходном посте.</p>
              <ul>
                {better.doubts.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </div>
          )}
          {better.changes.length > 0 && (
            <ul className="analysis-list">
              {better.changes.map((c) => (
                <li key={c.what}>
                  {text(c.what)}
                  {c.from && name(c.from) && <span className="row-meta"> (как у {name(c.from)})</span>}
                </li>
              ))}
            </ul>
          )}
          {better.openings.length > 0 && (
            <>
              <h3 className="analysis-sub">Другие первые строки</h3>
              <ul className="openings">
                {better.openings.map((o) => (
                  <li key={o.text}>
                    <div>
                      <p>{o.text}</p>
                      <p className="row-meta">{text(o.trick)}</p>
                    </div>
                    <Copy text={o.text} label="Скопировать" />
                  </li>
                ))}
              </ul>
            </>
          )}
          {better.video.length > 0 && (
            <>
              <h3 className="analysis-sub">Видео</h3>
              <ul className="analysis-list">
                {better.video.map((v) => (
                  <li key={v}>{text(v)}</li>
                ))}
              </ul>
            </>
          )}
          {better.steps.length > 0 && (
            <>
              <h3 className="analysis-sub">Что сделать в следующий раз</h3>
              <ol className="analysis-list">
                {better.steps.map((s) => (
                  <li key={s}>{text(s)}</li>
                ))}
              </ol>
            </>
          )}
        </section>
      )}

      {data.lessons.length > 0 && (
        <section className="block">
          <h2 className="block-title">Что взять у сильных постов</h2>
          <ul className="causes">
            {data.lessons.map((l, i) => (
              <li key={i} className="cause">
                <p className="row-main">
                  <b>{name(l.from)}</b>
                </p>
                <p>{text(l.what)}</p>
                {l.quote && <blockquote>{l.quote}</blockquote>}
                <p>
                  <b>У вас:</b> {text(l.apply)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="block">
        <h2 className="block-title">Похожие посты, которые сработали</h2>
        {strong.length > 0 ? (
          <ul className="peers">
            {strong.map((p) => (
              <Peer key={p.id} p={p} />
            ))}
          </ul>
        ) : (
          <p className="empty">Среди собранных постов похожих не нашлось. Чем больше постов приносит сборщик, тем точнее сравнение.</p>
        )}
        {weak.length > 0 && (
          <>
            <h3 className="analysis-sub">А эти не зашли</h3>
            <ul className="peers">
              {weak.map((p) => (
                <Peer key={p.id} p={p} />
              ))}
            </ul>
          </>
        )}
      </section>

      <details className="folded">
        <summary>Цифры, на которых стоит разбор ({data.facts.length})</summary>
        <ol className="analysis-list">
          {data.facts.map((f) => (
            <li key={f.id}>{text(f.text)}</li>
          ))}
        </ol>
        {data.videos.map((v) => (
          <p key={v.of} className="row-hint">
            <b>{name(v.of === 'SELF' ? 'VSELF' : `V${v.of}`)}:</b> {v.note}
          </p>
        ))}
        {data.unknown.length > 0 && (
          <>
            <h3 className="analysis-sub">Чего снаружи не видно</h3>
            <ul className="analysis-list">
              {data.unknown.map((u) => (
                <li key={u}>{text(u)}</li>
              ))}
            </ul>
          </>
        )}
      </details>
      <p className="row-meta">Разбор сделан {agoLabel(data.madeAt)}. Итог и сравнения посчитаны по замерам, причины и вариант текста предлагает ИИ: это предположения, а не обещание залёта.</p>
    </div>
  );
}
