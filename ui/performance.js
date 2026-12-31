// Live machine figures. History is kept while the app is open.

const SAMPLES = 90; // three minutes at one reading every two seconds

export function createPerformance({ h, icon, invoke, pageHead }) {
  const history = { cpu: [], memory: [], received: [], sent: [] };
  let timer = null;
  let current = null;

  const size = (bytes) => {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
    return `${bytes.toFixed(i > 1 ? 1 : 0)} ${units[i]}`;
  };
  const percent = (part, whole) => (whole ? (part / whole) * 100 : 0);
  const duration = (s) => `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h ${Math.floor((s % 3600) / 60)} min`;

  const svg = (tag, attributes) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
    return el;
  };

  /** A small line of recent values; hovering reads off any point. */
  function sparkline(label, format, max) {
    const area = svg('path', { class: 'area' });
    const line = svg('path', {});
    const chart = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${label}, last three minutes` });
    chart.append(area, line);
    const hair = h('div', { className: 'hair', hidden: true });
    const tip = h('div', { className: 'tip', hidden: true });
    const el = h('div', { className: 'spark' }, chart, hair, tip);
    let values = [];
    let at = null;

    const hover = () => {
      hair.hidden = tip.hidden = at === null || !values.length;
      if (tip.hidden) return;
      const i = Math.max(0, Math.min(values.length - 1, Math.round(at * (SAMPLES - 1)) - (SAMPLES - values.length)));
      const x = percent(SAMPLES - values.length + i, SAMPLES - 1);
      hair.style.left = tip.style.left = `${x}%`;
      const ago = (values.length - 1 - i) * 2;
      tip.textContent = `${format(values[i])} · ${ago ? `${ago} s ago` : 'now'}`;
    };
    el.onpointermove = (e) => { const box = el.getBoundingClientRect(); at = (e.clientX - box.left) / box.width; hover(); };
    el.onpointerleave = () => { at = null; hover(); };

    return {
      el,
      draw(data) {
        values = data;
        const top = max ?? Math.max(1024, ...data);
        // Newest value sits at the right edge.
        const points = data.map((v, i) => `${percent(SAMPLES - data.length + i, SAMPLES - 1)},${100 - Math.min(100, percent(v, top))}`);
        line.setAttribute('d', points.length ? `M${points.join('L')}` : '');
        area.setAttribute('d', points.length ? `M${points[0].split(',')[0]},100L${points.join('L')}L100,100Z` : '');
        hover();
      },
    };
  }

  function stat(symbol, title, { chart, meter = true } = {}) {
    const value = h('div', { className: 'stat-value' }, '–');
    const note = h('div', { className: 'dim small' }, '\u00a0');
    const fill = h('i');
    const el = h('section', { className: 'card stat' },
      h('h3', {}, icon(symbol), ` ${title}`), value, note,
      meter && h('div', { className: 'meter' }, fill), chart?.el);
    return {
      el,
      set(text, detail, share, data) {
        value.textContent = text;
        note.textContent = detail;
        fill.style.width = `${Math.min(100, share ?? 0)}%`;
        if (chart) chart.draw(data);
      },
    };
  }

  function stop() {
    clearTimeout(timer);
    current = null;
  }

  async function view() {
    const cpu = stat('microchip', 'CPU', { chart: sparkline('CPU use', (v) => `${v.toFixed(0)}%`, 100) });
    const memory = stat('memory', 'RAM', { chart: sparkline('RAM use', (v) => `${v.toFixed(0)}%`, 100) });
    const disk = stat('hard-drive', 'Disk');
    const down = sparkline('Network received', (v) => `${size(v)}/s`);
    const network = stat('network-wired', 'Network received', { chart: down, meter: false });
    const cores = h('div', { className: 'core-bars' });
    const rows = h('tbody');
    const uptime = h('span', { className: 'dim' });

    const id = {};
    current = id;

    const read = async () => {
      let s;
      try {
        s = await invoke('performance');
      } catch {
        s = null;
      }
      if (current !== id) return; // left the page
      if (s) draw(s);
      timer = setTimeout(read, 2000);
    };

    function draw(s) {
      const memoryShare = percent(s.memory_used, s.memory_total);
      for (const [key, v] of Object.entries({ cpu: s.cpu, memory: memoryShare, received: s.received, sent: s.sent })) {
        history[key].push(v);
        if (history[key].length > SAMPLES) history[key].shift();
      }
      cpu.set(`${s.cpu.toFixed(0)}%`, `${s.cores.length} cores`, s.cpu, history.cpu);
      memory.set(`${memoryShare.toFixed(0)}%`,
        `${size(s.memory_used)} of ${size(s.memory_total)}${s.swap_total ? `, swap ${size(s.swap_used)} of ${size(s.swap_total)}` : ''}`,
        memoryShare, history.memory);
      const diskShare = percent(s.disk_used, s.disk_total);
      disk.set(s.disk_total ? `${diskShare.toFixed(0)}%` : '–',
        s.disk_total ? `${size(s.disk_used)} of ${size(s.disk_total)}, ${size(s.disk_total - s.disk_used)} free` : 'Not available',
        diskShare);
      network.set(`${size(s.received)}/s`, `Sending ${size(s.sent)}/s`, 0, history.received);
      cores.replaceChildren(...s.cores.map((v, i) => h('div', {},
        h('span', {}, `Core ${i + 1}`),
        h('span', { className: 'meter' }, h('i', { style: `width:${Math.min(100, v)}%` })),
        h('span', {}, `${v.toFixed(0)}%`))));
      rows.replaceChildren(...(s.programs.length
        ? s.programs.map((p) => h('tr', {}, h('td', {}, p.name), h('td', {}, `${p.cpu.toFixed(1)}%`), h('td', {}, size(p.memory))))
        : [h('tr', {}, h('td', { colSpan: 3, className: 'dim' }, 'Nothing started by Dock5 is running.'))]));
      uptime.textContent = `Up ${duration(s.uptime)}`;
    }

    read();
    return [
      pageHead('Performance', 'How busy this machine is right now.', uptime),
      h('div', { className: 'stats' }, cpu.el, memory.el, disk.el, network.el),
      h('div', { className: 'table-wrap fit' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Running', 'CPU', 'RAM'].map((t) => h('th', {}, t)))), rows)),
      h('section', { className: 'card stat' }, h('h3', {}, 'Cores'), cores),
    ];
  }

  return { view, stop };
}
