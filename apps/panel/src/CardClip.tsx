import { useEffect, useRef, useState } from 'react';

/**
 * A clip on a card. A list may hold dozens of them, so the file is asked for only when the card comes near the screen,
 * and the player's buttons come with the first frame: until then the browser would keep redrawing its "loading" circle.
 */
export function CardClip({ src, className }: { src: string; className: string }) {
  const box = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (near || !box.current) return;
    const watch = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && setNear(true), { rootMargin: '300px' });
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [near]);
  const show = () => setReady(true);
  return <video ref={box} className={className} src={near ? src : undefined} controls={ready} preload="metadata" onLoadedData={show} onLoadedMetadata={show} onError={show} />;
}
