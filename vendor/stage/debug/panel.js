// Debug panel. Loaded only when the address has #debug (or the Stage was made
// with debug: true). Shows the tier, frame time, draw calls, the passes that
// ran, the current chapter and its progress, and the slowest frame seen in
// each tenth of the film, so a drop can be pinned to a place.

export function mount(stage) {
  const el = document.createElement('div');
  el.className = 'stage-debug';
  const text = document.createElement('div');
  const graph = document.createElement('canvas');
  graph.width = 240; graph.height = 36;
  el.appendChild(text);
  el.appendChild(graph);
  document.body.appendChild(el);
  const g = graph.getContext('2d');

  const history = new Float32Array(120);
  let head = 0, sum = 0, count = 0, worst = 0, lastText = 0;
  const buckets = new Float32Array(10);      // slowest interval (ms) per tenth of the film

  const onKey = (e) => {
    if (e.key === 'q' && e.altKey) stage.quality.setLevel((stage.quality.level + 1) % stage.quality.levels);
    if (e.key === 'r' && e.altKey) buckets.fill(0);
  };
  window.addEventListener('keydown', onKey);

  function update() {
    const s = stage.frameStats;
    const interval = s.interval || 0;
    history[head] = interval; head = (head + 1) % history.length;
    sum += interval; count++;
    if (interval > worst) worst = interval;
    const bucket = Math.min(9, Math.floor(stage.scroll.progress * 10));
    if (interval > buckets[bucket] && interval < 500) buckets[bucket] = interval;

    const t = performance.now();
    if (t - lastText < 200) return;
    lastText = t;
    const avg = count ? sum / count : 0;
    const q = stage.quality;
    const join = s.join ? `${s.join.name} ${s.join.from}>${s.join.to} ${(s.join.p * 100).toFixed(0)}%` : 'none';
    const low = Array.from(buckets, (v) => (v ? Math.round(1000 / v) : '-')).join(' ');
    text.innerHTML =
      `<b>stage</b> tier ${q.tier}  step ${q.level}  dpr ${q.dpr.toFixed(2)}${q.reduced ? '  reduced' : ''}${q.hdr ? '' : '  8-bit'}\n` +
      `frame ${avg.toFixed(1)} ms  worst ${worst.toFixed(0)}  script ${s.ms.toFixed(1)} ms\n` +
      `draws ${s.draws}  tris ${s.triangles}  ${s.rendered ? 'drawing' : 'asleep'} (${s.skipped} skipped)\n` +
      `passes ${s.passes.join(', ')}\n` +
      `chapter <b>${s.chapter}</b> ${(s.progress * 100).toFixed(1)}%  quiet ${(s.quiet * 100).toFixed(0)}%\n` +
      `join ${join}\n` +
      `scroll ${(stage.scroll.progress * 100).toFixed(1)}%  v ${stage.scroll.velocity.toFixed(3)}  ${stage.scroll.mode}\n` +
      `pointer ${stage.pointer.uv.x.toFixed(2)},${stage.pointer.uv.y.toFixed(2)}  speed ${stage.pointer.speed.toFixed(2)}  ghost ${stage.pointer.ghost.toFixed(2)}\n` +
      `min fps by tenth of film: ${low}\n` +
      `size ${stage.size.pixelWidth}x${stage.size.pixelHeight}  lights ${stage.lights}   alt+q step  alt+r reset`;
    sum = 0; count = 0; worst = 0;

    g.clearRect(0, 0, graph.width, graph.height);
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.fillRect(0, graph.height - (16.7 / 50) * graph.height, graph.width, 1);
    for (let i = 0; i < history.length; i++) {
      const v = history[(head + i) % history.length];
      const h = Math.min(v / 50, 1) * graph.height;
      g.fillStyle = v > 22 ? '#ff7a59' : v > 17.5 ? '#f2c14e' : '#7bd88f';
      g.fillRect(i * 2, graph.height - h, 2, h);
    }
  }

  return {
    element: el,
    update,
    buckets,
    dispose() { window.removeEventListener('keydown', onKey); el.remove(); },
  };
}
