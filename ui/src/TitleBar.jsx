// The desktop window's own title bar, so it follows the theme instead of Windows' colours.
import { useEffect, useState } from 'react';
import Mark from './Mark.jsx';
import { mayLeave } from './unsaved.js';

const icon = (path) => <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true"><path d={path} /></svg>;

export default function TitleBar() {
  const frame = window.__TAURI__.window.getCurrentWindow();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const check = () => frame.isMaximized().then(setMaximized, () => {});
    check();
    const stop = frame.onResized(check);
    return () => { stop.then((off) => off(), () => {}); };
  }, []);

  return (
    // Dragging the bar moves the window; double-clicking it maximizes.
    <div className="titlebar" data-tauri-drag-region>
      <span className="titlebar-name" data-tauri-drag-region><Mark />Dock5</span>
      <div className="window-buttons">
        <button type="button" aria-label="Minimize" onClick={() => frame.minimize()}>{icon('M0 5.5h10')}</button>
        <button type="button" aria-label={maximized ? 'Restore' : 'Maximize'} onClick={() => frame.toggleMaximize()}>
          {icon(maximized ? 'M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2' : 'M.5 .5h9v9h-9z')}
        </button>
        <button type="button" className="close" aria-label="Close" onClick={async () => { if (await mayLeave()) frame.close(); }}>{icon('M.5 .5l9 9M9.5 .5l-9 9')}</button>
      </div>
    </div>
  );
}
