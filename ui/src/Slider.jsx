// The highlight behind the chosen tab or menu item, which glides to the next one.
import { useLayoutEffect, useRef } from 'react';

const CHOSEN = '[aria-selected="true"], [aria-current="page"], [aria-pressed="true"]';

/** Put it inside a positioned container; it follows whichever child is chosen. */
export default function Slider() {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const pill = ref.current;
    const box = pill.parentElement;
    const move = () => {
      const chosen = box.querySelector(CHOSEN);
      pill.style.opacity = chosen ? '1' : '0';
      if (!chosen) return;
      // Measured against the container, however deep the chosen item sits.
      const outer = box.getBoundingClientRect();
      const inner = chosen.getBoundingClientRect();
      pill.style.transform = `translate(${inner.left - outer.left - box.clientLeft + box.scrollLeft}px, ${inner.top - outer.top - box.clientTop + box.scrollTop}px)`;
      pill.style.width = `${inner.width}px`;
      pill.style.height = `${inner.height}px`;
      // The first placement jumps; only later moves glide.
      requestAnimationFrame(() => pill.classList.add('ready'));
    };
    move();
    const changed = new MutationObserver(move);
    changed.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected', 'aria-current', 'aria-pressed'] });
    const resized = new ResizeObserver(move);
    resized.observe(box);
    for (const child of box.children) if (child !== pill) resized.observe(child);
    return () => { changed.disconnect(); resized.disconnect(); };
  });
  return <i ref={ref} className="slider" aria-hidden="true" />;
}
