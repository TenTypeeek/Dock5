// Loading bars and skeleton placeholders.
import { useSyncExternalStore } from 'react';

let pending = 0;
const watchers = new Set();
const change = (by) => { pending += by; watchers.forEach((f) => f()); };

/** Counts a request towards the bar at the top of the window. */
export function track(promise) {
  change(1);
  return promise.finally(() => change(-1));
}

/** The thin bar shown while something the user asked for is loading. */
export function TopBar() {
  const busy = useSyncExternalStore((f) => { watchers.add(f); return () => watchers.delete(f); }, () => pending > 0);
  return busy ? <div className="top-bar" role="progressbar" aria-label="Loading"><i /></div> : null;
}

/** A download or setup step. Messages like "FXServer: 12 MB of 67 MB" fill the bar. */
export function ProgressCard({ message }) {
  const found = message.match(/(\d+) MB of (\d+) MB/);
  const share = found && Number(found[2]) ? Math.min(100, (Number(found[1]) / Number(found[2])) * 100) : null;
  return (
    <div className="progress" role="status">
      <span>{message}{share !== null && ` · ${share.toFixed(0)}%`}</span>
      <div className={`meter ${share === null ? 'endless' : ''}`} role="progressbar" aria-valuenow={share ?? undefined}>
        <i style={share === null ? undefined : { width: `${share}%` }} />
      </div>
    </div>
  );
}

export const Bone = ({ w = '100%', h = 14, r = 99 }) => <span className="bone" aria-hidden="true" style={{ width: w, height: h, borderRadius: r }} />;

export function SkeletonRows({ rows = 5 }) {
  return (
    <div className="skeleton-rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i}><Bone w={28} h={28} r={9} /><Bone w={`${32 + ((i * 17) % 30)}%`} /><span className="grow" /><Bone w={70} /></div>
      ))}
    </div>
  );
}

export function SkeletonCard({ rows = 4, title = true }) {
  return (
    <section className="card">
      {title && <Bone w={150} h={18} />}
      <SkeletonRows rows={rows} />
    </section>
  );
}

export function SkeletonServer() {
  return (
    <div className="server-card skeleton" aria-busy="true" aria-label="Loading server">
      <div className="row"><Bone w={64} h={64} r={18} /><span className="grow" /><Bone w={90} h={24} /></div>
      <div className="stack"><Bone w="55%" h={24} /><Bone w="75%" /></div>
      <div className="row"><Bone w={50} /><span className="grow" /><Bone w={90} h={40} /><Bone w={42} h={40} /></div>
    </div>
  );
}
