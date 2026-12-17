import type { MouseEvent } from 'react';

const isOff = () => document.documentElement.dataset.motion === 'off';

/** What answers a press with a diamond running out from under the finger. */
const PRESSED = '.btn, .chip, .todo-item, .card, .row.is-link';
/** Parts with a press of their own: the card around them stays still. */
const OWN_PRESS = 'a, button, input, textarea, select, label, summary, video, form, iframe';

function burst(el: HTMLElement, x: number, y: number) {
  el.style.setProperty('--px', `${x}px`);
  el.style.setProperty('--py', `${y}px`);
  // The diamond is 20 px wide; it must reach the farthest corner, and its sides are nearer than its points.
  const reach = Math.hypot(Math.max(x, el.offsetWidth - x), Math.max(y, el.offsetHeight - y));
  const strong = el.matches('.card, .row') ? 0.2 : 0.4;
  el.animate(
    [
      { transform: 'scale(0)', opacity: strong },
      { transform: `scale(${(reach * 1.45) / 10})`, opacity: 0 },
    ],
    { duration: 560, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)', pseudoElement: '::after' },
  );
}

/** Light under the pointer and the press. One pair of listeners for the whole page, so the parts need not know of it. */
export function startMotion(): void {
  let frame = 0;
  document.addEventListener(
    'pointermove',
    (e) => {
      if (frame || isOff() || !(e.target instanceof Element)) return;
      const card = e.target.closest<HTMLElement>('.card');
      if (!card) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const box = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${e.clientX - box.left}px`);
        card.style.setProperty('--my', `${e.clientY - box.top}px`);
      });
    },
    { passive: true },
  );
  document.addEventListener('pointerdown', (e) => {
    if (isOff() || e.button !== 0 || !(e.target instanceof Element)) return;
    const el = e.target.closest<HTMLElement>(PRESSED);
    if (!el || el.matches(':disabled') || (el.matches('.card, .row') && !isBare(e.target, el))) return;
    const box = el.getBoundingClientRect();
    burst(el, e.clientX - box.left, e.clientY - box.top);
  });
  // Enter and Space press too, from the middle.
  document.addEventListener('click', (e) => {
    if (isOff() || e.detail !== 0 || !(e.target instanceof Element)) return;
    const el = e.target.closest<HTMLElement>('.btn, .chip, .todo-item');
    if (el && !el.matches(':disabled')) burst(el, el.offsetWidth / 2, el.offsetHeight / 2);
  });
}

/** The place pressed belongs to the card itself and not to something in it. */
function isBare(target: Element, card: Element): boolean {
  const own = target.closest(OWN_PRESS);
  return !own || !card.contains(own);
}

/** A card opens by a press anywhere on it, except on its own buttons and while its text is being selected. */
export const opensCard = (open: () => void) => (e: MouseEvent<HTMLElement>) => {
  if (!(e.target instanceof Element) || !isBare(e.target, e.currentTarget)) return;
  if (window.getSelection()?.toString()) return;
  open();
};
