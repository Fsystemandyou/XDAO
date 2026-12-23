/** A filter that narrows a list now, and the way to take it off. */
export type InForce = { label: string; off: () => void };

/**
 * The "фильтры" button of a list: the filters are folded under it. What narrows the list stays in sight while
 * they are folded, and is taken off with one click.
 */
export function FiltersButton({ open, onToggle, controls, inForce }: { open: boolean; onToggle: () => void; controls: string; inForce: InForce[] }) {
  return (
    <>
      <button type="button" className="chip" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
        фильтры {open ? '▴' : '▾'}
      </button>
      {!open &&
        inForce.map((f) => (
          <button key={f.label} type="button" className="chip is-on" title="Снять" aria-label={`Снять: ${f.label}`} onClick={f.off}>
            {f.label} ✕
          </button>
        ))}
    </>
  );
}
