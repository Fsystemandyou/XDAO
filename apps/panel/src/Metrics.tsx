import { agoLabel, compactNumber, isClipJob, type Gain, type ThreadCandidate } from '@xdao/shared';

/** Tiny line of view counts over time. Decorative next to the tempo number, so hidden from screen readers. */
export function Spark({ values }: { values: number[] }) {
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

/** The numbers of one post on X: a hit, the topic of a thread, or the team's own post. */
export interface Numbers {
  views: number | null;
  tempoPerHour: number | null;
  gain: Gain | null;
  spark?: number[];
}

/** From this share of growth a topic is worth a look before the others. */
const HOT_SHARE = 0.25;

const shareOf = (n: Numbers): number | null => {
  if (!n.gain || n.views === null || n.gain.views <= 0) return null;
  const before = n.views - n.gain.views;
  return before > 0 ? n.gain.views / before : null;
};

/** "+36 %" of what the post had before; a post that grew many times over says how many. */
export function gainShare(n: Numbers): string | null {
  const share = shareOf(n);
  if (share === null) return null;
  if (share >= 10) return `×${Math.round(share + 1)}`;
  return share >= 0.1 ? `+${Math.round(share * 100)} %` : `+${(share * 100).toFixed(1).replace('.', ',')} %`;
}

/** Over what time the gain was counted: measurements seldom cover exactly a day. */
export function spanLabel(hours: number): string {
  if (hours < 1) return `за ${Math.max(1, Math.round(hours * 60))} мин`;
  if (hours >= 23 && hours <= 25) return 'за сутки';
  return hours > 25 ? `за ${Math.round(hours / 24)} д` : `за ${Math.round(hours)} ч`;
}

export const tempoLabel = (n: Numbers) => (n.tempoPerHour === null ? '—' : `+${compactNumber(n.tempoPerHour)}`);
export const gainLabel = (n: Numbers) => (n.gain ? `+${compactNumber(n.gain.views)}` : '—');

/** The three numbers a post is judged by, in one row: how many saw it, how fast it goes, how much it gained. */
export function Metrics({ n }: { n: Numbers }) {
  const share = shareOf(n);
  return (
    <dl className="metrics">
      <div className="metric is-main">
        <dt>просмотры</dt>
        <dd>{n.views === null ? '—' : compactNumber(n.views)}</dd>
      </div>
      <div className={n.tempoPerHour === 0 ? 'metric is-still' : 'metric'} title="Сколько просмотров пост набирает в час, по замерам последних трёх часов.">
        <dt>
          темп
          {n.spark && <Spark values={n.spark} />}
        </dt>
        <dd>
          {tempoLabel(n)}
          {n.tempoPerHour !== null && <small>/ч</small>}
        </dd>
      </div>
      <div
        className={share !== null && share >= HOT_SHARE ? 'metric is-hot' : n.gain?.views === 0 ? 'metric is-still' : 'metric'}
        title="На сколько выросли просмотры между первым и последним замером за последние сутки."
      >
        <dt>
          {n.gain ? spanLabel(n.gain.hours) : 'рост'}
          {gainShare(n) && <b>{gainShare(n)}</b>}
        </dt>
        <dd>{gainLabel(n)}</dd>
      </div>
    </dl>
  );
}

type StepState = 'done' | 'warn' | 'going' | 'todo';
const STATE_WORD: Record<StepState, string> = { done: 'есть', warn: 'требует внимания', going: 'в работе', todo: 'нет' };

/** What a post has gone through on its way to X, and what it waits for now. */
export function readiness(c: ThreadCandidate): { steps: { name: string; state: StepState }[]; next: string; ready: boolean } {
  const job = c.job !== null && c.job.state !== 'error' ? c.job : null;
  const file = c.clip?.file;
  const clip: StepState = file?.state === 'ready' ? 'done' : (job && isClipJob(job.kind)) || c.clipWaiting ? 'going' : file?.state === 'error' || c.clipState === 'error' ? 'warn' : 'todo';
  const text: StepState = c.postText ? 'done' : job && (job.kind === 'write' || job.kind === 'edit') ? 'going' : 'todo';
  const check: StepState = !c.postText ? 'todo' : job?.kind === 'check' ? 'going' : c.remarks.length > 0 ? 'warn' : c.checked ? 'done' : 'todo';
  const posted: StepState = c.postedAt ? 'done' : 'todo';
  const ready = clip === 'done' && text === 'done' && check === 'done';

  let next = 'готов к публикации';
  if (c.postedAt) next = `запощен ${agoLabel(c.postedAt)}`;
  else if (clip === 'going') next = 'клип делается';
  else if (text === 'going') next = 'текст пишется';
  else if (check === 'going') next = job?.state === 'queued' ? 'ждёт сверки' : 'сверяется';
  else if (clip !== 'done') next = clip === 'warn' ? 'клип не получился' : 'нужен клип';
  else if (text !== 'done') next = 'нужен текст';
  else if (check === 'warn') next = `замечаний: ${c.remarks.length}`;
  else if (check !== 'done') next = 'нужна сверка';

  return {
    steps: [
      { name: 'герой', state: 'done' },
      { name: 'клип', state: clip },
      { name: 'текст', state: text },
      { name: 'сверка', state: check },
      { name: 'запощен', state: posted },
    ],
    next,
    ready: ready && !c.postedAt,
  };
}

/** Five marks: hero, clip, text, fact check, posted. With `names` each is signed, otherwise only the next step is said. */
export function Steps({ c, names = false }: { c: ThreadCandidate; names?: boolean }) {
  const { steps, next, ready } = readiness(c);
  return (
    <div className={names ? 'steps has-names' : 'steps'} role="img" aria-label={`Готовность: ${steps.map((s) => `${s.name} ${STATE_WORD[s.state]}`).join(', ')}. ${next}.`}>
      <ol>
        {steps.map((s) => (
          <li key={s.name} className={`step is-${s.state}`} title={`${s.name}: ${STATE_WORD[s.state]}`}>
            {names && <span>{s.name}</span>}
          </li>
        ))}
      </ol>
      <p className={ready ? 'steps-next is-ready' : 'steps-next'}>{next}</p>
    </div>
  );
}
