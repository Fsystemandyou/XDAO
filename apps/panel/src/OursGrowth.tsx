import { fineNumber, growthSum, type AccountGrowth, type GrowthBar } from '@xdao/shared';
import { useState } from 'react';
import { useKept } from './kept';

/** What an account's posts gained, bar by bar: by the hour over the last day, by the day since it was added. */

const PERIODS = [
  { id: 'day', label: '24 часа' },
  { id: 'week', label: '7 дней' },
  { id: 'all', label: 'всё время' },
] as const;
type Period = (typeof PERIODS)[number]['id'];

const MEASURES = [
  { id: 'views', label: 'просмотры', of: 'просмотров' },
  { id: 'likes', label: 'лайки', of: 'лайков' },
] as const;
type Key = (typeof MEASURES)[number]['id'];

const plus = (n: number) => `+${fineNumber(n)}`;
const postsWord = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'пост' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'поста' : 'постов');

function when(bar: GrowthBar, hourly: boolean, timeZone: string, short = false): string {
  const at = new Date(bar.at);
  if (hourly) {
    const t = (d: Date) => d.toLocaleTimeString('ru-RU', { timeZone, hour: '2-digit', minute: '2-digit' });
    return short ? t(at) : `${t(at)}–${t(new Date(at.getTime() + 3_600_000))}`;
  }
  return at.toLocaleDateString('ru-RU', { timeZone, day: '2-digit', month: '2-digit', ...(short ? {} : { weekday: 'short' }) });
}

/** A round step for the top of the scale: 1, 2 or 5 times a power of ten. */
function niceTop(max: number): number {
  if (max <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 5, 10].find((s) => s * power >= max)!;
  return step * power;
}

export function Growth({ growth }: { growth: AccountGrowth }) {
  const [periodKept, setPeriod] = useKept('ours-growth-period', 'week');
  const period: Period = PERIODS.find((p) => p.id === periodKept)?.id ?? 'week';
  const [keyKept, setKey] = useKept('ours-growth-measure', 'views');
  const key: Key = MEASURES.find((m) => m.id === keyKept)?.id ?? 'views';
  const [picked, setPicked] = useState<number | null>(null);
  const hourly = period === 'day';
  const bars = hourly ? growth.hourly : period === 'week' ? growth.daily.slice(-7) : growth.daily;
  const tz = growth.timeZone;
  const sum = growthSum(bars, key);
  const measure = MEASURES.find((m) => m.id === key)!;
  const top = niceTop(Math.max(0, ...bars.map((b) => b[key] ?? 0)));
  const added = new Date(growth.added).toLocaleDateString('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' });
  const shown = picked !== null && picked < bars.length ? bars[picked]! : null;
  const unit = hourly ? 'час' : 'день';
  const pick = (i: number | null) => setPicked(i);

  return (
    <section className="growth" aria-label="Прирост по дням">
      <div className="growth-head">
        <h2 className="growth-title">Прирост</h2>
        <div className="filters" role="group" aria-label="Период">
          {PERIODS.map((p) => (
            <button key={p.id} type="button" className={p.id === period ? 'chip is-on' : 'chip'} aria-pressed={p.id === period} onClick={() => { setPeriod(p.id); setPicked(null); }}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="filters" role="group" aria-label="Что считать">
          {MEASURES.map((m) => (
            <button key={m.id} type="button" className={m.id === key ? 'chip is-on' : 'chip'} aria-pressed={m.id === key} onClick={() => setKey(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <p className="growth-sum">
        <b>{sum.total === null ? '—' : plus(sum.total)}</b> {measure.of} {hourly ? 'за 24 часа' : period === 'week' ? `за ${bars.length === 7 ? '7 дней' : `${bars.length} дн.`}` : `с ${added}`}
        {sum.total !== null && sum.measured > 0 && (
          <small>
            в среднем {plus(Math.round(sum.total / sum.measured))} в {unit}
            {sum.best && sum.best[key]! > 0 && <> · лучший {unit}: {when(sum.best, hourly, tz, true)}, {plus(sum.best[key]!)}</>}
          </small>
        )}
      </p>
      {period !== 'day' && <p className="growth-note">В панели с {added}: раньше этой даты прирост не считается. Сегодняшний день ещё идёт.</p>}

      <div className="growth-plot" onPointerLeave={() => pick(null)}>
        <div className="growth-scale" aria-hidden="true">
          <span>{fineNumber(top)}</span>
          <span>{fineNumber(top / 2)}</span>
          <span>0</span>
        </div>
        <div className={`growth-bars${bars.length > 40 ? ' is-dense' : ''}`}>
          {bars.map((b, i) => {
            const v = b[key];
            const label = `${when(b, hourly, tz)}: ${v === null ? 'замеров не было' : `${plus(v)} ${measure.of}`}`;
            return (
              <button
                key={b.at}
                type="button"
                className={`growth-bar${v === null ? ' is-gap' : ''}${shown === b ? ' is-picked' : ''}`}
                aria-label={label}
                onPointerEnter={() => pick(i)}
                onFocus={() => pick(i)}
                onClick={() => pick(i)}
              >
                <span style={{ height: v === null ? undefined : `${Math.max(v > 0 ? 1.5 : 0, (v / top) * 100)}%` }} />
              </button>
            );
          })}
        </div>
        <div className="growth-axis" aria-hidden="true">
          <span>{bars[0] ? when(bars[0], hourly, tz, true) : ''}</span>
          {bars.length > 4 && <span>{when(bars[Math.floor(bars.length / 2)]!, hourly, tz, true)}</span>}
          <span>{bars.at(-1) ? (hourly ? 'сейчас' : 'сегодня') : ''}</span>
        </div>
      </div>

      <p className="growth-readout" aria-live="polite">
        {shown ? (
          <>
            <b>{when(shown, hourly, tz)}</b>
            {shown.views === null ? (
              ' — замеров не было, рост попал в следующий столбик'
            ) : (
              <>
                {' '}
                {plus(shown.views)} просмотров, {plus(shown.likes ?? 0)} лайков
                {shown.posts > 0 && `, вышло ${shown.posts} ${postsWord(shown.posts)}`}
                {shown.span > 1 && ` (за ${shown.span} ${hourly ? 'ч' : 'дн.'}: перед этим замеров не было)`}
              </>
            )}
          </>
        ) : (
          <span className="growth-hint">Наведите или нажмите на столбик, чтобы увидеть {hourly ? 'час' : 'день'}.</span>
        )}
      </p>

      <details className="growth-table">
        <summary>Таблицей</summary>
        <table>
          <thead>
            <tr>
              <th>{hourly ? 'Час' : 'День'}</th>
              <th>Просмотры</th>
              <th>Лайки</th>
              <th>Постов вышло</th>
            </tr>
          </thead>
          <tbody>
            {[...bars].reverse().map((b) => (
              <tr key={b.at}>
                <td>{when(b, hourly, tz)}</td>
                <td>{b.views === null ? '—' : plus(b.views)}</td>
                <td>{b.likes === null ? '—' : plus(b.likes)}</td>
                <td>{b.posts || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
