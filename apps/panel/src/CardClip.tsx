import { useState } from 'react';

const length = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;

/**
 * A clip on a card. A list may hold dozens of them, so a card shows a still, a picture like any other, and the player
 * with the file itself comes only when the clip is pressed.
 */
export function CardClip({ src, poster, seconds, className }: { src: string; poster: string; seconds?: number | null; className: string }) {
  const [playing, setPlaying] = useState(false);
  const [broken, setBroken] = useState(false);
  if (playing) return <video className={className} src={src} controls autoPlay preload="auto" />;
  return (
    <button type="button" className={`${className} clip-poster`} aria-label="Включить клип" onClick={() => setPlaying(true)}>
      {!broken && <img src={poster} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />}
      <span className="shot-play" aria-hidden="true">
        ▶
      </span>
      {seconds != null && seconds > 0 && <span className="clip-length">{length(seconds)}</span>}
    </button>
  );
}
