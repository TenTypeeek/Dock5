// Edits not saved yet, so leaving a form can be checked first.
import { useEffect } from 'react';

let pending = '';
let ask = null;

export const setAsker = (asker) => { ask = asker; };

/** A form names what it holds while it differs from what is saved, and '' otherwise. */
export function useUnsaved(what) {
  useEffect(() => {
    pending = what;
    return () => { if (pending === what) pending = ''; };
  }, [what]);
}

export const unsaved = () => !!pending;

/** True when there is nothing to lose, or the person agrees to lose it. */
export async function mayLeave() {
  if (!pending) return true;
  if (!(await ask(`Discard your unsaved changes to ${pending}?`, { confirm: 'Discard' }))) return false;
  pending = '';
  return true;
}

// Closing or reloading the browser tab.
addEventListener('beforeunload', (e) => { if (pending) e.preventDefault(); });
