// How hard the machine is being pushed: 0 is idle, 100 means it cannot take more.

const RECENT = 12; // one minute of five-second samples

const LEVELS = [
  [50, 'Comfortable', 'Room for more players and resources.'],
  [70, 'Busy', 'Fine for now. Watch it as the server grows.'],
  [85, 'Strained', 'Expect lag at peak times. Trim heavy resources or plan an upgrade.'],
  [101, 'Upgrade', 'This machine cannot keep up. Move to a stronger one.'],
];

/** The score is the tightest of the things that can run out, averaged over the last minute. */
export function loadOf(history, perf) {
  const average = (list) => {
    const last = list.slice(-RECENT);
    return last.length ? last.reduce((a, b) => a + b, 0) / last.length : 0;
  };
  const parts = [
    ['processor', average(history.cpu)],
    ['busiest CPU core', average(history.core)],
    ['memory', average(history.memory)],
    ['disk space', perf?.disk_total ? (perf.disk_used / perf.disk_total) * 100 : 0],
  ];
  // A nearly full disk matters; a half full one is not load.
  const [limit, raw] = parts.filter(([name, v]) => name !== 'disk space' || v > 85).sort((a, b) => b[1] - a[1])[0];
  const score = Math.min(100, Math.round(raw));
  const [, level, general] = LEVELS.find(([below]) => score < below);
  const disk = limit === 'disk space';
  const word = disk ? 'Disk full' : level;
  const advice = disk ? 'The disk is nearly full. Free up space, or backups and databases will start failing.' : general;
  return { score, word, advice, limit };
}

export default function LoadMeter({ history, perf }) {
  if (!perf) return <p className="dim">Measuring…</p>;
  const { score, word, advice, limit } = loadOf(history, perf);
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
