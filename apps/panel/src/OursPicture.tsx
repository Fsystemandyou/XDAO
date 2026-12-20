import { countWord, fineNumber, PICTURE_FROM, PICTURE_SOLID, teaches, type Learned, type Picture, type Trait, type TraitKind, type TraitMark } from '@xdao/shared';
import { timesExact } from './Ours';
import { go } from './route';

const KIND: Record<TraitKind, { title: string; in: string }> = {
  topic: { title: 'Тема', in: 'тема' },
  media: { title: 'Картинка или видео', in: 'пост' },
  video: { title: 'Длина видео', in: 'видео' },
  opening: { title: 'Первая строка', in: 'первая строка' },
  length: { title: 'Длина текста', in: 'текст' },
  hour: { title: 'Время выхода', in: 'выход' },
  style: { title: 'Откуда текст', in: 'текст' },
};

const MARK: Record<TraitMark, string> = {
  up: 'лучше других',
  down: 'хуже других',
  'maybe-up': 'похоже, лучше',
  'maybe-down': 'похоже, хуже',
  same: 'разницы нет',
  few: 'мало постов',
};
/** A visible gap that luck explains as well is not "no difference". */
const markName = (t: Trait) => (t.mark === 'same' && (t.times >= 1.25 || t.times <= 0.8) ? 'может быть случай' : MARK[t.mark]);
const LOOK: Record<TraitMark, string> = { up: 'is-hit', down: 'is-low', 'maybe-up': 'is-good', 'maybe-down': 'is-good', same: '', few: '' };

const named = (t: Pick<Trait, 'by' | 'name' | 'times'>) => `${KIND[t.by].in} ${t.by === 'topic' ? `«${t.name}»` : t.name} (${timesExact(t.times)})`;
const posts = (n: number) => `${n} ${countWord(n, ['пост', 'поста', 'постов'])}`;

/** The table in a sentence or two. */
function Summary({ traits }: { traits: Trait[] }) {
  const of = (...marks: TraitMark[]) => traits.filter((t) => marks.includes(t.mark));
  const up = of('up').sort((a, b) => b.times - a.times);
  const down = of('down').sort((a, b) => a.times - b.times);
  const maybe = of('maybe-up').sort((a, b) => b.times - a.times).slice(0, 3);
  return (
    <div className="analysis-sum">
      {up.length > 0 && <p>Идёт лучше других: {up.map(named).join(', ')}.</p>}
      {down.length > 0 && <p>Идёт хуже других: {down.map(named).join(', ')}.</p>}
      {up.length + down.length === 0 && <p>Надёжной разницы пока нет: то, что видно, может быть случайностью.</p>}
      {maybe.length > 0 && <p>Стоит проверить на следующих постах: {maybe.map(named).join(', ')}.</p>}
    </div>
  );
}

/** What works on the account, by all its posts. */
export function Works({ picture, accountId }: { picture: Picture; accountId: number }) {
  if (picture.posts < PICTURE_FROM) {
    return (
      <p className="empty">
        Картина появится, когда у аккаунта наберётся хотя бы {PICTURE_FROM} постов старше двух суток. Сейчас {picture.posts}.
      </p>
    );
  }
  const kinds = [...new Set(picture.traits.map((t) => t.by))];
  return (
    <section className="works">
      {picture.posts < PICTURE_SOLID && <p className="run-note is-warn">Пока {posts(picture.posts)}. Уверенные выводы начинаются примерно с {PICTURE_SOLID}, до этого смотрите как на подсказку.</p>}
      <Summary traits={picture.traits} />
      <p className="row-hint">Посты старше двух суток за 90 дней: {picture.posts}. Каждый сравнён с теми, что вышли рядом с ним, поэтому рост самого аккаунта не мешает. «×2» значит вдвое больше обычного.</p>
      {kinds.map((kind) => (
        <div key={kind} className="works-kind">
          <h2 className="block-title">{KIND[kind].title}</h2>
          <ul className="works-rows">
            {picture.traits
              .filter((t) => t.by === kind)
              // A pile of one or two posts is not at the head of the list, however lucky they were.
              .sort((a, b) => Number(a.mark === 'few') - Number(b.mark === 'few'))
              .map((t) => (
                <li key={t.name}>
                  <span className="works-name">{t.name}</span>
                  <b>{timesExact(t.times)}</b>
                  <span className="works-note">
                    {posts(t.posts)}, обычно {fineNumber(t.views)} ·{' '}
                    <button type="button" className="link-btn" onClick={() => go(['ours', accountId, t.best.postId])}>
                      лучший {timesExact(t.best.times)}
                    </button>
                  </span>
                  <span className={`verdict ${LOOK[t.mark]}`}>{markName(t)}</span>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Openings({ title, of }: { title: string; of: Learned['strong'] }) {
  if (of.length === 0) return null;
  return (
    <>
      <h3 className="foot-label">{title}</h3>
      <ul className="learned-list">
        {of.map((p) => (
          <li key={p.postId}>
            <b>{timesExact(p.times)}</b> <span>{p.opening}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** What the writer of new posts is told about the results of ours. Shown, so that nobody has to guess what it has learned. */
export function LearnedNote({ learned }: { learned: Learned }) {
  if (!teaches(learned)) {
    return (
      <p className="row-hint learned">
        {learned.posts < learned.needed
          ? `Новые тексты начнут учитывать ваши результаты, когда наберётся ${learned.needed} постов старше двух суток. Сейчас ${learned.posts}.`
          : 'Сильных постов, на которых можно учиться, пока нет: все набирают примерно одинаково.'}
      </p>
    );
  }
  return (
    <details className="more learned">
      <summary>Чему панель учится на ваших постах</summary>
      <p className="row-hint">Это видит ИИ, когда пишет новый пост. Посчитано по {learned.posts} постам. Перенимается только подача: факты, имена и цифры из старых постов в новый не идут.</p>
      <Openings title="Так начинались лучшие" of={learned.strong} />
      <Openings title="Так начинались худшие" of={learned.weak} />
      {learned.traits.length > 0 && (
        <>
          <h3 className="foot-label">Что заметно по цифрам</h3>
          <ul className="learned-list">
            {learned.traits.map((t) => (
              <li key={`${t.by}${t.name}`}>
                <b>{timesExact(t.times)}</b>{' '}
                <span>
                  {KIND[t.by].in} {t.name}, {posts(t.posts)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 className="foot-label">Из разборов</h3>
      {learned.causes.length === 0 ? (
        <p className="row-hint">Пока пусто. Разберите кнопкой «Анализировать» несколько самых сильных и самых слабых постов: выводы о тексте попадут сюда.</p>
      ) : (
        <ul className="learned-list">
          {learned.causes.map((c, i) => (
            <li key={i}>
              <b>{c.effect === 'plus' ? 'помогло' : 'мешало'}</b> <span>{c.what}</span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
