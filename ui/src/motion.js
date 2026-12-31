import { useEffect, useRef, useState } from 'react';

/** Follows `target`, easing to each new value instead of jumping. */
export function useTween(target, duration = 900) {
  const [value, setValue] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      shown.current = target;
      setValue(target);
      return undefined;
    }
    const from = shown.current;
    const start = performance.now();
    let frame;
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      shown.current = from + (target - from) * (1 - (1 - t) ** 3);
      setValue(shown.current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);
  return value;
}

export function Tween({ value, format = (v) => v.toFixed(0) }) {
  return format(useTween(value));
}
