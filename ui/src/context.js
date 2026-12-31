import { createContext, useContext, useEffect, useState } from 'react';
import { track } from './loading.jsx';

export const AppContext = createContext(null);
/** How many actions have worked and failed, so a button can show how its own went. */
export const outcomes = { ok: 0, failed: 0 };
export const useApp = () => useContext(AppContext);

/** Loads a value from the backend; `reload` fetches it again. */
export function useLoad(load, deps) {
  const [state, setState] = useState({ loading: true, data: undefined, error: null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    track(load()).then(
      (data) => current && setState({ loading: false, data, error: null }),
      (error) => current && setState({ loading: false, data: undefined, error: String(error) }),
    );
    return () => { current = false; };
  }, [...deps, round]);
  return { ...state, reload: () => setRound((r) => r + 1) };
}
