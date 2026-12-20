import { clock, clockExact, isClipJob, isOwnFile, JOB_STEPS, parseYouTubeId, OWN_STYLE_MAX, POST_LONG_CHARS, POST_STYLES, trimProblem, underline, type Dossier, type PostStyle, type RemarkKind, type StyleSettings, type ThreadCandidate } from '@xdao/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTyped } from './kept';
import { searchOnYouTube } from './links';
import { Recorder } from './Recorder';
import { askCheck, askClip, askEdit, askTrim, askWatch, askWrite, cancelJob, fetchFacts, fetchStyle, saveStyle, saveText, sendClipFile, takeHero, undoText } from './api';

export const FAILED = 'Сервер панели не отвечает, ничего не изменилось. Попробуйте ещё раз.';

/** Sends one request: blocks the buttons while it goes, shows the server's refusal in words, then refreshes the screen. */
export function useAsk(onChange: () => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = async (send: () => Promise<string | null>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      const refused = await send();
      setProblem(refused);
      onChange();
      return refused === null;
    } catch {
      setProblem(FAILED);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, ask, forget: () => setProblem(null) };
}

export const isOpen = (c: ThreadCandidate) => c.job !== null && c.job.state !== 'error';
/** Something about the hero is about to change by itself: the screen asks often. */
export const isMoving = (c: ThreadCandidate) => isOpen(c) || c.watching !== null;

/** Why the last work on the text failed. Trouble with the clip is said beside the clip. */
const textTrouble = (c: ThreadCandidate) => (c.job?.state === 'error' && !isClipJob(c.job.kind) ? c.job.error : null);

/* ---------- the style ---------- */

/** The style of the posts to be written next. One for the whole niche, kept on the server. */
export function StylePicker() {
  const [style, setStyle] = useState<StyleSettings | null>(null);
  const [own, setOwn] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(() => {
    setProblem(null);
    fetchStyle()
      .then((s) => {
        known.current = s;
        setStyle(s);
      })
      .catch(() => setProblem('Стиль не загрузился.'));
  }, []);
  useEffect(load, [load]);

  const shown = useRef(style);
  shown.current = style;
  /** The style as the server is last known to hold it: what a refusal puts back. */
  const known = useRef<StyleSettings | null>(null);
  // One after another: a second change made before the first is written would read the server without it and
  // put the old value back over it.
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  // What is in the box of the own style right now: a save that comes back closes the box only if nothing was typed since.
  const ownNow = useRef(own);
  ownNow.current = own;
  const save = (change: Partial<StyleSettings>): Promise<boolean> => {
    if (!shown.current) return Promise.resolve(false);
    setStyle((s) => s && { ...s, ...change });
    setProblem(null);
    const done = saves.current.then(async () => {
      // The style is one for everybody: only what was changed here is laid over what is on the server now,
      // or a tab opened an hour ago would put back the own style a colleague has rewritten since.
      // Neither question waits for ever: the next change stands behind this one.
      const fetched = await inTime(fetchStyle(), 15_000).catch(() => null);
      if (fetched) known.current = fetched;
      const base = known.current ?? shown.current;
      if (!base) return false;
      const next = { ...base, ...change };
      setStyle(next);
      const refused = await inTime(saveStyle(next), 30_000).catch((err: unknown) => (err instanceof Error && err.message === 'timeout' ? UNSURE : FAILED));
      if (refused) {
        // Back to what the server holds, as far as it is known; the change itself did not go through.
        setStyle(known.current ?? base);
        setProblem(refused);
      } else known.current = next;
      return refused === null;
    });
    saves.current = done.catch(() => undefined);
    return done;
  };

  if (!style) {
    return problem ? (
      <p className="run-note is-error">
        {problem}{' '}
        <button type="button" className="link-btn" onClick={load}>
          Повторить
        </button>
      </p>
    ) : null;
  }
  const pick = (id: PostStyle) => {
    // Own style without words has nothing to write by: ask for them first.
    if (id === 'own') setOwn(own ?? style.ownStyle);
    // Words typed and not saved stay open: another style is chosen, the words are not thrown away.
    else if (own === null || own.trim() === style.ownStyle.trim()) setOwn(null);
    if (id !== 'own' || style.ownStyle) void save({ style: id });
  };

  return (
    <div className="style-bar">
      <span className="foot-label">Стиль постов</span>
      <div className="views" role="radiogroup" aria-label="Стиль постов">
        {POST_STYLES.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={style.style === s.id} title={s.hint} className={style.style === s.id ? 'chip is-on' : 'chip'} onClick={() => pick(s.id)}>
            {s.name}
          </button>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={style.long} onChange={(e) => void save({ long: e.target.checked })} />
        длинный пост, до {POST_LONG_CHARS} знаков (нужен X Premium)
      </label>
      {own !== null && (
        <div className="own-style">
          <textarea
            value={own}
            maxLength={OWN_STYLE_MAX}
            rows={5}
            placeholder="Опишите, как писать: с чего начинать, какой тон, как заканчивать. Можно вставить пример поста."
            onChange={(e) => setOwn(e.target.value)}
          />
          <div className="post-actions">
            <button type="button" className="btn btn-solid" disabled={!own.trim()} onClick={() => void save({ style: 'own', ownStyle: own.trim() }).then((ok) => ok && ownNow.current === own && setOwn(null))}>
              Сохранить стиль
            </button>
            <button type="button" className="btn" onClick={() => setOwn(null)}>
              Закрыть
            </button>
          </div>
        </div>
      )}
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/* ---------- a job in progress ---------- */

function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** What is being done with the post: the step, how long it has been going, and a way to stop it. */
export function Progress({ c, onChange }: { c: ThreadCandidate; onChange: () => void }) {
  const open = isOpen(c);
  const now = useNow(open);
  const { busy, problem, ask } = useAsk(onChange);
  if (!c.job || !open) return null;
  const steps = JOB_STEPS[c.job.kind];
  const waiting = c.job.state === 'queued';
  return (
    <div className="progress" role="status">
      <div className="progress-head">
        <strong>{waiting ? 'В очереди' : c.job.kind === 'clip' && c.recordOnly && c.videos.length > 0 ? 'ИИ смотрит ролики…' : `${steps[c.job.step] ?? steps[0]}…`}</strong>
        <span>
          {!waiting && `${c.job.step + 1}/${steps.length} · `}
          {clock((now - Date.parse(c.job.startedAt)) / 1000)}
        </span>
        {!isClipJob(c.job.kind) && (
          <button type="button" className="btn" disabled={busy} onClick={() => void ask(() => cancelJob(c.id))}>
            Отмена
          </button>
        )}
      </div>
      {waiting && c.job.error && <p className="story-note">{c.job.error}</p>}
      {waiting && !c.job.error && now - Date.parse(c.job.startedAt) > 60_000 && <p className="story-note">Ждёт дольше обычного. Одновременно идут две работы; если других нет, проверьте, что окно диспетчера (npm run worker) открыто.</p>}
      <div className="progress-bar" aria-hidden="true">
        {steps.map((s, i) => (
          <i key={s} className={waiting || i > c.job!.step ? '' : i < c.job!.step ? 'is-done' : 'is-now'} />
        ))}
      </div>
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/** Takes a hero the filters turned down. Not offered where a minor is concerned; the server refuses that too. */
export function TakeHero({ c, onChange }: { c: ThreadCandidate; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  if (c.rejectReason === 'minor') return null;
  return (
    <div className="post-actions">
      <button type="button" className="btn" disabled={busy} title="Герой перейдёт к годным." onClick={() => void ask(() => takeHero(c.id))}>
        {c.status === 'manual' ? 'Взять' : 'Взять всё равно'}
      </button>
      {problem && <span className="run-note is-error">{problem}</span>}
    </div>
  );
}

/** The "Написать" button, the running job, or the way to the finished post. */
export function WriteBox({ c, onChange, onOpenPost }: { c: ThreadCandidate; onChange: () => void; onOpenPost: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  return (
    <div className="write-box">
      {textTrouble(c) && <p className="run-note is-error">{textTrouble(c)}</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
      {isOpen(c) ? (
        <Progress c={c} onChange={onChange} />
      ) : c.postText ? (
        <button type="button" className="btn btn-solid btn-wide" onClick={onOpenPost}>
          Открыть пост
        </button>
      ) : (
        <button type="button" className="btn btn-solid btn-wide" disabled={busy || c.clipWaiting} onClick={() => void ask(() => askWrite(c.id))}>
          {c.clipWaiting ? 'Сначала найдём клип' : 'Написать'}
        </button>
      )}
    </div>
  );
}

const UNSURE = 'Сервер панели не ответил вовремя. Сохранилось ли изменение, неизвестно: обновите страницу и проверьте.';

/** The answer, or a refusal when it does not come in the time given: a line that hangs must not hold up what waits behind it. */
const inTime = <T,>(asked: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const late = setTimeout(() => reject(new Error('timeout')), ms);
    asked.then(resolve, reject).finally(() => clearTimeout(late));
  });

/* ---------- the text ---------- */

const REMARK: Record<RemarkKind, string> = { wrong: 'расходится с фактами', unsure: 'нет подтверждения', opinion: 'домысел о человеке' };

export function PostEditor({ c, onChange }: { c: ThreadCandidate; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const [draft, setDraft] = useTyped(`text:${c.id}`);
  const [wish, setWish] = useTyped(`wish:${c.id}`);
  // The text the draft was started from: a draft now outlives the card, and the post may change meanwhile.
  const [base, setBase] = useTyped(`base:${c.id}`);
  // A box for a wish that was opened and left empty is not opened again by itself: it would take the cursor
  // every time this post comes on screen.
  useEffect(() => {
    if (wish === '') setWish(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id]);
  const [chosen, setChosen] = useState<number | null>(null);
  // What was just saved by hand, until the server's own copy of it arrives: on a slow line that takes seconds,
  // and till then the text on screen, the one copied and the one taken into the next edit would be the old one.
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => setSaved(null), [c.postText]);
  const text = saved ?? c.postText ?? '';
  const open = isOpen(c);
  const blocked = busy || open;
  // The server takes a text typed by hand while the clip is being trimmed or styled: only work on the text itself is in the way.
  const saveWaits = open && c.job !== null && c.job.kind !== 'trim' && c.job.kind !== 'style';
  // The post's text is no longer the one the draft was started from (a colleague, another tab, an edit by Claude).
  const outdated = draft !== null && base !== null && saved === null && c.postText !== null && c.postText !== base;
  const untouched = outdated && draft === base;
  useEffect(() => {
    // Nothing was typed into it: the newer text is simply shown.
    if (!untouched) return;
    setDraft(null);
    setBase(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [untouched]);

  if (draft !== null) {
    return (
      <div className="editor">
        <textarea className="post-edit" value={draft} rows={Math.min(28, Math.max(8, Math.ceil(draft.length / 70) + draft.split('\n').length / 2))} onChange={(e) => setDraft(e.target.value)} readOnly={busy} aria-label="Текст поста" />
        <div className="post-actions">
          <button type="button" className="btn btn-solid" disabled={busy || saveWaits || !draft.trim()} onClick={() => void ask(() => saveText(c.id, draft.trim())).then((ok) => { if (ok) { setSaved(draft.trim()); setBase(null); setDraft(null); } })}>
            Сохранить
          </button>
          <button type="button" className="btn" onClick={() => { setDraft(null); setBase(null); }}>
            Не сохранять
          </button>
          <span className="row-meta">{[...draft.trim()].length} знаков</span>
        </div>
        {outdated && !untouched && <p className="run-note">Пока вы правили, текст этого поста изменился (другая вкладка, коллега или правка с Claude). Здесь ваш вариант: «Сохранить» заменит новый текст им, «Не сохранять» покажет новый.</p>}
        {saveWaits && <p className="run-note">С текстом этого поста сейчас идёт работа. Сохранить можно, когда она закончится: набранное никуда не денется.</p>}
        {problem && <p className="run-note is-error">{problem}</p>}
      </div>
    );
  }

  const fix = (instruction: string) =>
    void ask(() => askEdit(c.id, instruction)).then((ok) => {
      if (ok) setWish(null);
    });

  return (
    <div className="editor">
      <p className="post-text">
        {underline(text, c.remarks).map((piece, i) => {
          const { remark } = piece;
          if (!remark) return <span key={i}>{piece.text}</span>;
          const n = c.remarks.indexOf(remark);
          return (
            <mark key={i} className={`remark-${remark.kind}${chosen === n ? ' is-chosen' : ''}`} title={remark.note} onClick={() => setChosen(chosen === n ? null : n)}>
              {piece.text}
            </mark>
          );
        })}
      </p>
      <p className="row-meta">{[...text].length} знаков</p>

      {!c.checked && !open && <p id={c.remarks.length > 0 ? undefined : 'post-check'} className="run-note is-warn">Этот текст не сверяли с фактами и нынешним клипом.</p>}
      {c.remarks.length > 0 ? (
        <div className="remarks" id="post-check">
          <span className="foot-label">Есть замечания: {c.remarks.length}</span>
          <ul>
            {c.remarks.map((r, i) => (
              <li key={i} className={chosen === i ? 'is-chosen' : ''}>
                <b className={`remark-${r.kind}`}>{REMARK[r.kind]}</b>
                {r.phrase && <q>{r.phrase.length > 90 ? `${r.phrase.slice(0, 90)}…` : r.phrase}</q>}
                <span>{r.note}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : c.checked && (
        <p className="story-note">Сверено с фактами, замечаний нет. Перед публикацией просмотрите источники сами.</p>
      )}

      {textTrouble(c) && <p className="run-note is-error">{textTrouble(c)}</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
      <Progress c={c} onChange={onChange} />

      {!open && <span className="foot-label">Текст</span>}
      {!open && (
        <div className="post-actions">
          {!c.checked && (
            <button type="button" className="btn btn-solid" title="Одна проверка, тратит подписку Claude." disabled={blocked} onClick={() => void ask(() => askCheck(c.id))}>
              Сверить факты
            </button>
          )}
          {c.remarks.length > 0 && (
            <button type="button" className="btn" disabled={blocked} onClick={() => fix('Исправь все замечания сверки фактов: поправь то, что расходится с фактами, и убери или смягчи то, чему нет подтверждения.')}>
              Исправить замечания
            </button>
          )}
          <button type="button" className="btn" disabled={blocked} onClick={() => { setBase(text); setDraft(text); }}>
            Править вручную
          </button>
          <button type="button" className="btn" disabled={blocked} onClick={() => setWish(wish === null ? '' : null)}>
            Поправить с Claude
          </button>
          <button type="button" className="quiet-btn" disabled={blocked} title="В выбранном сейчас стиле. Прежний текст можно будет вернуть." onClick={() => void ask(() => askWrite(c.id))}>
            Написать заново
          </button>
          {c.canUndo && (
            <button type="button" className="quiet-btn" disabled={blocked} onClick={() => void ask(() => undoText(c.id))}>
              Вернуть прежний
            </button>
          )}
        </div>
      )}
      {wish !== null && !open && (
        <form
          className="wish"
          onSubmit={(e) => {
            e.preventDefault();
            if (wish.trim().length >= 3) fix(wish.trim());
          }}
        >
          <textarea autoFocus value={wish} maxLength={1000} rows={2} placeholder="Что поправить? Например: сделай первый абзац короче и начни с суммы" onChange={(e) => setWish(e.target.value)} />
          <button type="submit" className="btn btn-solid" disabled={blocked || wish.trim().length < 3}>
            Поправить
          </button>
        </form>
      )}
    </div>
  );
}

/* ---------- what it was written from ---------- */

/** The site of a page. An address that is no address is shown as it is: one odd line must not take the whole card down. */
export const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** The collected facts, each with its page: the quickest way to check a doubtful place. Loaded when opened. */
export function Facts({ id }: { id: number }) {
  const [facts, setFacts] = useState<Dossier | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const open = () => {
    if (facts) return;
    setProblem(null);
    fetchFacts(id).then(setFacts, () => setProblem('Факты не загрузились.'));
  };
  return (
    <details className="card-part found-facts" onToggle={(e) => e.currentTarget.open && open()}>
      <summary>Факты и цитаты, по которым написан пост</summary>
      {problem && <p className="run-note is-error">{problem}</p>}
      {facts && (
        <ul>
          {facts.facts.map((f) => (
            <li key={f.text}>
              {f.text}{' '}
              <a href={f.url} target="_blank" rel="noreferrer">
                {host(f.url)}
              </a>
            </li>
          ))}
          {facts.quotes.map((q) => (
            <li key={q.text}>
              {q.who}: <q>{q.text}</q>{' '}
              <a href={q.url} target="_blank" rel="noreferrer">
                {host(q.url)}
              </a>
            </li>
          ))}
          {facts.unknown.map((u) => (
            <li key={u} className="is-unknown">
              Неизвестно или спорно: {u}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/* ---------- trimming ---------- */

/** New edges for the clip, in seconds of the whole video: by the buttons alone, from the player or by a small step. */
export function Trim({ c, player, onChange }: { c: ThreadCandidate; player: () => HTMLVideoElement | null; onChange: () => void }) {
  const clip = c.clip!;
  const [edges, setEdges] = useState<{ from: number; to: number } | null>(null);
  const { busy, problem, ask } = useAsk(onChange);
  // New edges came from the server: the old ones here would be about another clip.
  useEffect(() => setEdges(null), [clip.startS, clip.endS]);

  if (isOpen(c) && c.job?.kind === 'trim') return <Progress c={c} onChange={onChange} />;
  if (!edges) {
    return (
      <>
        {c.job?.kind === 'trim' && c.job.state === 'error' && <p className="run-note is-error">{c.job.error}</p>}
        <button type="button" className="btn" disabled={isOpen(c)} onClick={() => setEdges({ from: clip.startS, to: clip.endS })}>
          Обрезать
        </button>
      </>
    );
  }
  const { from, to } = edges;
  const wrong = trimProblem(from, to);
  const same = from === clip.startS && to === clip.endS;
  const here = () => clip.startS + Math.round((player()?.currentTime ?? 0) * 10) / 10;
  const row = (key: 'from' | 'to', label: string, take: string) => (
    <div className="trim-row">
      <span className="trim-at">
        {label} <b>{clockExact(edges[key])}</b>
      </span>
      <button type="button" className="chip" title="Взять место, где сейчас стоит плеер" onClick={() => setEdges({ ...edges, [key]: here() })}>
        {take}
      </button>
      {[-5, -1, -0.2, 0.2, 1, 5].map((d) => (
        <button key={d} type="button" className="chip" aria-label={`${label}: ${d > 0 ? 'позже' : 'раньше'} на ${String(Math.abs(d)).replace('.', ',')} с`} onClick={() => setEdges({ ...edges, [key]: Math.max(0, Math.round((edges[key] + d) * 100) / 100) })}>
          {d > 0 ? `+${String(d).replace('.', ',')}` : `−${String(-d).replace('.', ',')}`}
        </button>
      ))}
    </div>
  );
  return (
    <div className="trim">
      {row('from', 'Начало', 'начало здесь')}
      {row('to', 'Конец', 'конец здесь')}
      <div className="post-actions">
        <button type="button" className="btn btn-solid" disabled={busy || wrong !== null || same} onClick={() => void ask(() => askTrim(clip.file.clipId, from, to))}>
          Вырезать{wrong === null && !same ? ` ${Math.round(to - from)} с` : ''}
        </button>
        <button type="button" className="btn" onClick={() => setEdges(null)}>
          Отмена
        </button>
      </div>
      <p className={wrong ? 'run-note is-error' : 'story-note'}>{wrong ?? `Поставьте плеер на нужное место и нажмите «начало здесь» или «конец здесь». Кнопками −5 и +5 можно взять и шире, чем сейчас: ${isOwnFile(clip.youtubeId) ? 'вырезается из вашего файла' : 'вырезается из всего ролика'}.`}</p>
      {problem && <p className="run-note is-error">{problem}</p>}
      {!problem && !busy && c.job?.kind === 'trim' && c.job.state === 'error' && <p className="run-note is-error">{c.job.error}</p>}
    </div>
  );
}

/** The moment a YouTube link points at: "t=75", "t=1m15s". The player opens there. */
function startInLink(url: string): number | null {
  const t = /[?&#](?:t|start)=(?:(\d+)h)?(?:(\d+)m)?(\d+)?s?(?:&|$)/.exec(url.trim());
  return (t ? Number(t[1] ?? 0) * 3600 + Number(t[2] ?? 0) * 60 + Number(t[3] ?? 0) : 0) || null;
}

type Edges = { startS: number; endS: number };

/** The operator's own file before it is sent: the stretch is marked in it by two buttons. Not marked, the whole file goes. */
function FilePart({ file, onEdges }: { file: File; onEdges: (edges: Edges | null) => void }) {
  const player = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [at, setAt] = useState<{ from: number | null; to: number | null }>({ from: null, to: null });
  /** Some files (mkv, avi) the browser cannot show, and the server still takes them. */
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    setShown(true);
    setAt({ from: null, to: null });
    return () => URL.revokeObjectURL(made);
  }, [file]);
  const mark = (key: 'from' | 'to') => {
    const video = player.current;
    if (!video) return;
    const next = { ...at, [key]: Math.round(video.currentTime * 10) / 10 };
    setAt(next);
    // One of the two marked: the other is the edge of the file.
    const end = next.to ?? (Number.isFinite(video.duration) ? Math.floor(video.duration * 10) / 10 : null);
    onEdges(end === null ? null : { startS: next.from ?? 0, endS: end });
  };
  if (!shown) return <p className="story-note">Этот файл браузер показать не может, но панель его возьмёт целиком.</p>;
  return (
    <div className="own-file">
      {url && <video ref={player} src={url} controls playsInline onError={() => setShown(false)} />}
      <div className="trim-row">
        <button type="button" className={at.from === null ? 'chip' : 'chip is-on'} onClick={() => mark('from')}>
          начало здесь{at.from === null ? '' : `: ${clockExact(at.from)}`}
        </button>
        <button type="button" className={at.to === null ? 'chip' : 'chip is-on'} onClick={() => mark('to')}>
          конец здесь{at.to === null ? '' : `: ${clockExact(at.to)}`}
        </button>
        {(at.from !== null || at.to !== null) && (
          <button
            type="button"
            className="chip"
            onClick={() => {
              setAt({ from: null, to: null });
              onEdges(null);
            }}
          >
            весь файл
          </button>
        )}
      </div>
    </div>
  );
}

/** The server takes no videos but can have them watched, and some are still not watched. */
const toWatch = (c: ThreadCandidate) => c.recordOnly && c.canWatch && c.clip?.file.state !== 'ready' && c.videos.some((v) => !v.moment && !v.unfit);
/** A search that failed hours ago says nothing about what the button would do now. */
const STALE_MS = 3 * 3_600_000;
const clipError = (c: ThreadCandidate) => (c.job?.kind === 'clip' && c.job.state === 'error' && Date.now() - Date.parse(c.job.startedAt) < STALE_MS ? c.job.error : null);

/** Heroes whose videos this page has already asked to be watched: once is enough, whatever came of it. */
const wished = new Set<number>();

/** Has the model watch the videos found and name the stretch. Stands over the list of videos: it is the next thing to do with them. */
export function WatchVideos({ c, onChange }: { c: ThreadCandidate; onChange: () => void }) {
  const { busy, problem, ask } = useAsk(onChange);
  const has = c.videos.some((v) => v.moment);
  const wish = toWatch(c) && !has && c.watching === null && c.job?.kind !== 'clip';
  const changed = useRef(onChange);
  changed.current = onChange;
  // The hero stays on the screen for a moment: the one who leafs through them does not want the videos of each.
  useEffect(() => {
    if (!wish || wished.has(c.id)) return;
    const timer = setTimeout(() => {
      wished.add(c.id);
      void askWatch(c.id).then(() => changed.current(), () => wished.delete(c.id));
    }, 1500);
    return () => clearTimeout(timer);
  }, [c.id, wish]);
  if (!c.recordOnly || !c.canWatch) return null;
  if (isOpen(c) && c.job?.kind === 'clip') return <Progress c={c} onChange={onChange} />;
  if (c.watching) {
    return (
      <p className="fact fact-warn" role="status">
        {c.watching === 'now' ? 'ИИ смотрит ролики, таймкоды появятся здесь сами' : 'ролики следующие в очереди у ИИ, таймкоды появятся сами'}
      </p>
    );
  }
  const error = clipError(c);
  return (
    <div className="watch-videos">
      {toWatch(c) && (
        <>
          <button type="button" className={has ? 'btn' : 'btn btn-solid'} disabled={busy || isOpen(c)} onClick={() => void ask(() => askClip(c.id))}>
            {has ? 'Найти ещё отрезок' : 'Найти таймкоды'}
          </button>
          <span className="story-note">ИИ посмотрит ролики сам, около минуты на каждый. Окно можно закрыть.</span>
        </>
      )}
      {!error && !has && c.watchNote && <p className="story-note">{c.watchNote}</p>}
      {error && <p className="run-note is-error">{error}</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
    </div>
  );
}

/** Asks for another clip, or for the first one when the thread did not look for it. The operator may name the video. */
export function FindClip({ c, onChange, onOpen }: { c: ThreadCandidate; onChange: () => void; /** See Videos: the recorder has been opened or closed. */ onOpen?: (open: boolean) => void }) {
  const { busy, problem, ask, forget } = useAsk(onChange);
  const [own, setOwn] = useState<{ url: string; file: File | null; edges: Edges | null } | null>(null);
  const [film, setFilm] = useState<string | null>(null);
  const show = (youtubeId: string | null) => {
    setFilm(youtubeId);
    onOpen?.(youtubeId !== null);
  };
  // Whatever comes from the server meanwhile, an open recorder stays.
  if (film) return <Recorder c={c} youtubeId={film} title={null} from={startInLink(own?.url ?? '')} onClose={() => show(null)} onChange={() => { setOwn(null); onChange(); }} />;
  if (c.clipWaiting) return null;
  // Over the list of videos the same is shown by WatchVideos.
  const above = c.recordOnly && c.canWatch && c.videos.length > 0 && c.clip?.file.state !== 'ready';
  if (isOpen(c) && c.job?.kind === 'clip') return above ? null : <Progress c={c} onChange={onChange} />;
  const error = above ? null : clipError(c);
  const edges = own?.file ? own.edges : null;
  const wrong = edges ? trimProblem(edges.startS, edges.endS) : null;
  const linked = own && !own.file ? parseYouTubeId(own.url) : null;
  return (
    <>
      {error && <p className="run-note is-error">{error}</p>}
      {problem && <p className="run-note is-error">{problem}</p>}
      {/* While the server takes no videos, all it can do is find the links: whoever has them needs no such button. */}
      {!(c.recordOnly && (c.clip || c.videos.length > 0)) && (
        <button type="button" className={c.clip ? 'quiet-btn' : 'btn'} disabled={busy || isOpen(c)} title="Ролики, которые уже смотрели, второй раз не берутся. Поиск занимает несколько минут." onClick={() => void ask(() => askClip(c.id))}>
          {c.recordOnly ? 'Найти ролики' : c.clip ? 'Найти другой клип' : 'Найти клип'}
        </button>
      )}
      {!own && (
        <button type="button" className={c.clip ? 'quiet-btn' : 'btn'} disabled={busy || isOpen(c)} onClick={() => setOwn({ url: '', file: null, edges: null })}>
          Свой ролик
        </button>
      )}
      {!c.clip && (
        <a className="btn" href={searchOnYouTube(c.name, c.counterpart)} target="_blank" rel="noreferrer" title="Откроется поиск YouTube. Ссылку на найденный ролик вставьте в «Свой ролик».">
          Искать на YouTube
        </a>
      )}
      {own && (
        <form
          className="posted-form"
          onSubmit={(e) => {
            e.preventDefault();
            const { file } = own;
            if (linked && (e.nativeEvent as SubmitEvent).submitter?.getAttribute('name') === 'film') return show(linked);
            void ask(() => (file ? sendClipFile(c.id, file, edges) : askClip(c.id, { url: own.url.trim(), startS: null, endS: null }))).then((ok) => ok && setOwn(null));
          }}
        >
          {own.file ? (
            <button type="button" className="chip" disabled={busy} title="Убрать файл" onClick={() => setOwn({ ...own, file: null, edges: null })}>
              {own.file.name.length > 28 ? `${own.file.name.slice(0, 25)}…` : own.file.name} ×
            </button>
          ) : (
          <input
            autoFocus
            value={own.url}
            placeholder="Ссылка на ролик YouTube"
            aria-label="Ссылка на ролик YouTube"
            spellCheck={false}
            onChange={(e) => setOwn({ ...own, url: e.target.value })}
          />
          )}
          {!own.file && (
            <label className="btn file-btn">
              Файл с компьютера
              <input type="file" accept="video/*,.mkv" onChange={(e) => setOwn({ ...own, file: e.target.files?.[0] ?? null, edges: null })} />
            </label>
          )}
          {!own.file && (
            <button type="submit" name="film" className="btn btn-solid" disabled={busy || !linked}>
              Снять самому
            </button>
          )}
          {(own.file || !c.recordOnly || c.canWatch) && <button type="submit" className={own.file ? 'btn btn-solid' : 'btn'} disabled={busy || (!own.file && !own.url.trim()) || wrong !== null}>
            {own.file ? (busy ? 'Загружаю…' : edges && !wrong ? `Взять ${Math.round(edges.endS - edges.startS)} с` : 'Взять файл') : c.recordOnly ? 'Найти таймкоды' : 'Пусть найдёт панель'}
          </button>}
          <button
            type="button"
            className="btn"
            onClick={() => {
              setOwn(null);
              forget();
            }}
          >
            Отмена
          </button>
          {own.file && <FilePart file={own.file} onEdges={(next) => setOwn((o) => (o ? { ...o, edges: next } : o))} />}
          <p className={wrong ? 'run-note is-error' : 'story-note'}>
            {wrong ??
              (own.file
                ? 'Отметьте кусок кнопками под плеером. Не отметите: короткий файл возьмётся целиком, а в файле от 140 секунд до получаса панель сама найдёт нужный момент по речи.'
                : c.recordOnly
                  ? `«Снять самому»: ролик откроется здесь, останется нажать «Начать запись» и «Стоп».${c.canWatch ? ' «Найти таймкоды»: ИИ посмотрит ролик и назовёт отрезок.' : ''}`
                  : '«Снять самому»: ролик откроется здесь, останется нажать «Начать запись» и «Стоп». «Пусть найдёт панель»: она поищет момент сама, если YouTube отдаст ей ролик.')}
          </p>
        </form>
      )}
    </>
  );
}

/**
 * Answers do not always come back in the order they were asked for. The one asked for before an action can arrive
 * after the one asked for after it, and the screen would go back to the old state: a job just started would look
 * not started. Call the result before asking; what it returns says, when the answer is here, whether to show it.
 */
export function useNewest(): () => () => boolean {
  const asked = useRef(0);
  const shown = useRef(0);
  return useCallback(() => {
    const mine = ++asked.current;
    return () => {
      if (mine < shown.current) return false;
      shown.current = mine;
      return true;
    };
  }, []);
}

/** Reloads now and then, and every 2 seconds while something is being done. Not while nobody is looking. */
export function useRefresh(load: () => void | Promise<unknown>, hurry: boolean, calmMs = 15_000) {
  const latest = useRef(load);
  latest.current = load;
  // On a slow line an answer takes longer than two seconds: the next question waits for it instead of piling up behind it.
  // Not for ever: a question that hangs (the line dropped without a word) is given up on after half a minute,
  // or this screen would stand still until the browser itself lets go.
  const waiting = useRef(0);
  const tick = useCallback(() => {
    if (document.hidden || Date.now() - waiting.current < 30_000) return;
    const asked = latest.current();
    if (!asked) return;
    const at = Date.now();
    waiting.current = at;
    void asked.finally(() => {
      if (waiting.current === at) waiting.current = 0;
    });
  }, []);
  useEffect(() => {
    const timer = setInterval(tick, hurry ? 2_000 : calmMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [tick, hurry, calmMs]);
}
