import { REJECT_REASON_TEXT, agoLabel, compactNumber, type Analytics } from '@xdao/shared';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { fetchAnalytics } from './api';
import { Loading } from './Logo';

const THREAD_STATUS: Record<string, string> = {
  queued: 'в очереди',
  analyzing: 'разбор сюжета',
  searching: 'поиск героев',
  filtering: 'отсев',
  clipping: 'поиск клипов',
  done: 'готовы (5 героев)',
  partial: 'готовы частично',
  failed: 'остановлены',
};

const PROVIDER: Record<string, string> = {
  'gemini-cli': 'Gemini по подписке',
  'claude-cli': 'Claude по подписке',
  gemini: 'Gemini по ключу API',
};

function Table({ title, note, head, rows, empty }: { title: string; note?: string; head: string[]; rows: ReactNode[][]; empty: string }) {
  return (
    <section className="block">
      <h2 className="block-title">{title}</h2>
      {note && <p className="block-note">{note}</p>}
      {rows.length > 0 ? (
        <table className="table">
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={h} className={i > 0 ? 'num' : undefined} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((cells, r) => (
              <tr key={r}>
                {cells.map((cell, i) => (i === 0 ? <th key={i} scope="row">{cell}</th> : <td key={i} className="num">{cell}</td>))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">{empty}</p>
      )}
    </section>
  );
}

const WORKED = { topic: 'тема', style: 'стиль', clip: 'видео' } as const;

const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2).replace('.', ',')}`;

const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');

export function AnalyticsView() {
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchAnalytics()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Не удалось загрузить.'));
  }, []);
  useEffect(load, [load]);

  const found = data ? data.candidates.accepted + data.candidates.rejected + data.candidates.manual : 0;
  const clipsTried = data ? data.clips.found + data.clips.none + data.clips.error : 0;

  return (
    <main className="page">
      <div className="title-row">
        <h1>Аналитика</h1>
        {data && (
          <p className="title-count">
            залёт: от {compactNumber(data.minViews)} просмотров за {data.windowHours} ч
          </p>
        )}
      </div>

      {error && (
        <div className="notice notice-error" role="alert">
          <span>Данные не загрузились. {error}</span>
          <button type="button" className="btn" onClick={load}>
            Загрузить снова
          </button>
        </div>
      )}
      {!data && !error && <Loading text="Загружаю…" />}

      {data && (
        <>
          <Table
            title="Наши посты"
            note="Посты, у которых при отметке «Запостил» дали ссылку. Просмотры панель перечитывает сама: первые трое суток каждые два часа, потом раз в день."
            head={['Герой', 'Сюжет', 'Вышел', 'Просмотры']}
            rows={data.own.map((p) => [<a href={p.url} target="_blank" rel="noreferrer">{p.name}</a>, p.plot ?? '—', agoLabel(p.postedAt), p.views === null ? 'ещё не читали' : compactNumber(p.views)])}
            empty="Пока пусто. Выложив пост, нажмите на нём «Запостил» и вставьте ссылку: здесь появится, сколько он набрал."
          />
          <Table
            title="Что сработало"
            note="Те же посты вместе: по теме исходного поста, по стилю текста, с клипом и без. Обычно: столько набрал средний из них. По одному-двум постам выводов не делайте."
            head={['Что', 'Постов', 'Обычно', 'Лучший']}
            rows={data.worked.map((w) => [`${WORKED[w.by]}: ${w.name}`, w.posts, compactNumber(w.usual), compactNumber(w.best)])}
            empty="Появится, когда у выложенных постов будут ссылки и первые замеры."
          />
          <Table
            title="Когда выходят залёты"
            note="Посты ниши за 30 дней по времени выхода, без репостов. Доля: сколько из вышедших в эти часы набрали порог."
            head={['Часы', 'Постов', 'Залётов', 'Доля']}
            rows={data.hours.map((h) => [`${String(h.from).padStart(2, '0')}:00–${String((h.from + 3) % 24).padStart(2, '0')}:00`, h.posts, h.hits, share(h.hits, h.posts)])}
            empty="Замеров просмотров пока нет."
          />
          <Table
            title="Категории сейчас"
            note={`Посты ниши за последние ${data.windowHours} ч. Залёт: пост, набравший порог просмотров.`}
            head={['Категория', 'Постов', 'Залётов', 'Просмотры залётов']}
            rows={data.categories.map((c) => [c.name, c.posts, c.hits, compactNumber(c.hitViews)])}
            empty="За это окно постов ещё нет. Они появятся, когда агенты начнут сбор."
          />
          <Table
            title="Авторы"
            note={`За 30 дней, только посты с известными просмотрами. Залёт засчитан, если порог набран, пока посту не больше ${data.windowHours} ч: старый пост с миллионами сюда не входит.`}
            head={['Автор', 'Постов', 'Залётов', 'Доля залётов', 'Лучший пост']}
            rows={data.authors.map((a) => [`@${a.handle}`, a.posts, a.hits, share(a.hits, a.posts), compactNumber(a.bestViews)])}
            empty="Замеров просмотров пока нет."
          />
          <Table
            title="Файлы парсера"
            note="Последние 20 файлов из папки inbox. Отсеяно: новые посты, которые панель не взяла, слишком старые или почти без просмотров. Без картинки карточка пустая, а по обрезанному тексту не делается пересказ."
            head={['Пришёл', 'Постов', 'Новых', 'Отсеяно', 'Замеров', 'Без картинки', 'Обрезан текст', 'Пропущено']}
            rows={data.files.map((f) => [
              new Date(f.receivedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
              f.broken ? 'файл сломан' : f.posts,
              f.created ?? '—',
              f.filtered,
              f.measured ?? '—',
              f.noPicture,
              f.textCut,
              f.skipped,
            ])}
            empty="Файлов ещё не было."
          />
          <Table
            title="О ком ниша пишет чаще всего"
            note="За 30 дней. Этих героев отсев считает недавними повторами."
            head={['Герой', 'Постов', 'Лучший пост', 'Известность']}
            rows={data.heroes.map((h) => [h.name, h.posts, h.bestViews === null ? '—' : compactNumber(h.bestViews), h.fame ?? '—'])}
            empty="Размеченных постов с героями пока нет."
          />
          <Table
            title="Нити за 30 дней"
            head={['Состояние', 'Нитей']}
            rows={data.threads.map((t) => [THREAD_STATUS[t.status] ?? t.status, t.count])}
            empty="Нитей ещё не было."
          />
          <Table
            title="Отсев героев"
            note={`Найдено кандидатов: ${found}. Прошли отсев: ${data.candidates.accepted} (${share(data.candidates.accepted, found)}).`}
            head={['Причина отказа', 'Кандидатов', 'Доля от найденных']}
            rows={data.candidates.reasons.map((r) => [REJECT_REASON_TEXT[r.reason] ?? r.reason, r.count, share(r.count, found)])}
            empty="Отказов пока нет."
          />
          <Table
            title="Клипы"
            note={`Проверено героев: ${clipsTried}. Клип найден у ${data.clips.found} (${share(data.clips.found, clipsTried)}).`}
            head={['Результат', 'Героев']}
            rows={[
              ['клип найден', data.clips.found],
              ['подходящего ролика нет', data.clips.none],
              ['проверить не удалось', data.clips.error],
              ['ещё не искали', data.clips.pending],
            ]}
            empty=""
          />
          <Table
            title="Вызовы ИИ за 7 дней"
            note="«Лимит» показывает, сколько раз инструмент ответил, что квота подписки исчерпана."
            head={['Инструмент', 'Успешно', 'Лимит', 'Ошибка']}
            rows={data.llm.map((l) => [PROVIDER[l.provider] ?? l.provider, l.ok, l.quota, l.error])}
            empty="Вызовов ещё не было."
          />
          <Table
            title="На что уходит подписка Claude"
            note={`В пересчёте на цены API: за сутки ${usd(data.spend.todayUsd)}, за 7 дней ${usd(data.spend.weekUsd)}. Деньги по подписке не списываются, но её лимит тратится в тех же долях.${data.spend.since ? ` Учёт ведётся с ${new Date(data.spend.since).toLocaleDateString('ru-RU')}.` : ''}`}
            head={['Работа', 'Вызовов', 'Токенов', 'Стоимость', 'За вызов']}
            rows={data.spend.purposes.map((p) => [p.name, p.calls, compactNumber(p.tokens), usd(p.costUsd), usd(p.costUsd / p.calls)])}
            empty="Учёт только что включён, вызовов ещё не было."
          />
          <Table
            title="Сбор по дням"
            head={['День', 'Новых постов', 'Замеров просмотров']}
            rows={data.days.map((d) => [d.day, d.posts, d.measurements])}
            empty=""
          />
        </>
      )}
    </main>
  );
}
