// How hard the machine is being pushed: 0 is idle, 100 means it cannot take more.
import { TriangleAlert } from 'lucide-react';
import { size } from './format.js';

const RECENT = 12; // one minute of five-second samples

const LEVELS = [
  [50, 'Comfortable', 'Room for more players and resources.'],
  [70, 'Busy', 'Fine for now. Watch it as the server grows.'],
  [85, 'Strained', 'Expect lag at peak times. Trim heavy resources or plan an upgrade.'],
  [101, 'Upgrade', 'This machine cannot keep up. Move to a stronger one.'],
];

/** The score is the tightest of processor and memory, averaged over the last minute. */
export function loadOf(history) {
  const average = (list) => {
    const last = list.slice(-RECENT);
    return last.length ? last.reduce((a, b) => a + b, 0) / last.length : 0;
  };
  const parts = [
    ['processor', average(history.cpu)],
    ['busiest CPU core', average(history.core)],
    ['memory', average(history.memory)],
  ];
  const [limit, raw] = parts.sort((a, b) => b[1] - a[1])[0];
  const score = Math.min(100, Math.round(raw));
  const [, word, advice] = LEVELS.find(([below]) => score < below);
  return { score, word, advice, limit };
}

export default function LoadMeter({ history, perf }) {
  if (!perf) return <p className="dim">Measuring…</p>;
  const { score, word, advice, limit } = loadOf(history);
  const around = 2 * Math.PI * 52;
  return (
    <div className="meter-ring">
      <svg viewBox="0 0 120 120" role="meter" aria-valuenow={score} aria-valuemin={0} aria-valuemax={100} aria-label={`Server load ${score} of 100, ${word}`}>
        <circle className="rest" cx="60" cy="60" r="52" />
        <circle className="used" cx="60" cy="60" r="52" strokeDasharray={around} strokeDashoffset={around * (1 - score / 100)} />
        <text className="score" x="60" y="62">{score}</text>
        <text className="word" x="60" y="82">{word}</text>
      </svg>
      <div>
        <p>{advice}</p>
        <p className="dim small">Set by {limit}, averaged over the last minute. 100 means the machine is full.</p>
      </div>
    </div>
  );
}

/** Running out of disk is its own problem, shown apart from how hard the machine works. */
export function DiskWarning({ perf }) {
  if (!perf?.disk_total) return null;
  const used = Math.round((perf.disk_used / perf.disk_total) * 100);
  if (used < 85) return null;
  return (
    <section className="tile full disk-warning" role="alert">
      <TriangleAlert size={20} />
      <p><b>The disk is {used}% full</b>, with {size(perf.disk_total - perf.disk_used)} free. Free up space, or backups and databases will start failing.</p>
    </section>
  );
}
