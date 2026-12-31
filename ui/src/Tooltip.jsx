// Shows every `title` in the app's own style instead of the system's tooltip.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export default function Tooltips() {
  const [tip, setTip] = useState(null);
  const box = useRef(null);

  useEffect(() => {
    let timer;
    let owner = null;
    const hide = () => { clearTimeout(timer); owner = null; setTip(null); };
    const show = (e) => {
      const element = e.target.closest?.('[title], [data-tip]');
      if (element === owner) return;
      hide();
      if (!element) return;
      // Moving the text away stops the system tooltip from appearing as well.
      if (element.title) {
        element.dataset.tip = element.title;
        if (!element.getAttribute('aria-label') && !element.textContent.trim()) element.setAttribute('aria-label', element.title);
        element.removeAttribute('title');
      }
      owner = element;
      timer = setTimeout(() => {
        if (element.isConnected) setTip({ text: element.dataset.tip, at: element.getBoundingClientRect() });
      }, e.type === 'focusin' ? 0 : 350);
    };
    const focus = (e) => { if (e.target.matches(':focus-visible')) show(e); };
    addEventListener('pointerover', show);
    addEventListener('focusin', focus);
    addEventListener('focusout', hide);
    addEventListener('pointerdown', hide);
    addEventListener('keydown', hide);
    addEventListener('scroll', hide, true);
    return () => {
      hide();
      removeEventListener('pointerover', show);
      removeEventListener('focusin', focus);
      removeEventListener('focusout', hide);
      removeEventListener('pointerdown', hide);
      removeEventListener('keydown', hide);
      removeEventListener('scroll', hide, true);
    };
  }, []);

  // Centred above its owner, moved below or sideways to stay on screen.
  useLayoutEffect(() => {
    if (!tip) return;
    const el = box.current;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(tip.at.left + tip.at.width / 2 - width / 2, window.innerWidth - width - 8));
    const above = tip.at.top - height - 8;
    el.style.left = `${left}px`;
    el.style.top = `${above < 8 ? tip.at.bottom + 8 : above}px`;
  }, [tip]);

  return tip ? <div ref={box} className="tip" role="tooltip">{tip.text}</div> : null;
}
