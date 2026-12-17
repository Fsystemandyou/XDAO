import { compactNumber, type NicheInfo } from '@xdao/shared';
import { useState } from 'react';
import { saveRules } from './api';
import { FAILED } from './Writing';

const PRESETS = [
  { minViews: 100_000, windowHours: 72 },
  { minViews: 300_000, windowHours: 48 },
  { minViews: 600_000, windowHours: 30 },
];

/** What makes a post a hit: views and age. Changed here, it applies at once to what is already collected. */
export function Rules({ niche, onChange }: { niche: NicheInfo; onChange: () => void }) {
  const [draft, setDraft] = useState<{ views: string; hours: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (!draft) {
    return (
      <button type="button" className="link-btn" onClick={() => setDraft({ views: String(niche.minViews / 1000), hours: String(niche.windowHours) })}>
        изменить порог
      </button>
    );
  }
  const minViews = Math.round(Number(draft.views.replace(',', '.')) * 1000);
  const windowHours = Number(draft.hours);
  const save = async () => {
    setBusy(true);
    const refused = await saveRules({ minViews, windowHours }).catch(() => FAILED);
    setBusy(false);
    setProblem(refused);
    if (refused) return;
    setDraft(null);
    onChange();
  };
  return (
    <form
      className="inline-form rules"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        <span>Просмотров от, тысяч</span>
        <input type="number" min={1} max={100_000} step="any" value={draft.views} onChange={(e) => setDraft({ ...draft, views: e.target.value })} />
      </label>
      <label>
        <span>Не старше, часов</span>
        <input type="number" min={6} max={168} value={draft.hours} onChange={(e) => setDraft({ ...draft, hours: e.target.value })} />
      </label>
      {PRESETS.map((p) => (
        <button key={p.minViews} type="button" className={p.minViews === minViews && p.windowHours === windowHours ? 'chip is-on' : 'chip'} onClick={() => setDraft({ views: String(p.minViews / 1000), hours: String(p.windowHours) })}>
          {compactNumber(p.minViews)} · {p.windowHours} ч
        </button>
      ))}
      <button type="submit" className="btn btn-solid" disabled={busy || !(minViews >= 1000) || !(windowHours >= 6)}>
        Сохранить
      </button>
      <button type="button" className="btn" onClick={() => setDraft(null)}>
        Отмена
      </button>
      {problem && <span className="run-note is-error">{problem}</span>}
    </form>
  );
}
