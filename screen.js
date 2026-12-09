// auricle Analyser for LUNA: the screen, drawn as the plugin's AnalyserScreen.cpp draws it (same
// colours, alphas and strokes), scaled to the panel's width: peak as the glowing outline, RMS
// as the solid body inside, the -1 dBTP streaming limit as a glowing line, and coral marks at
// the top where the true peak went over it.

const AnalyserScreen = (() => {
  const COLS = 264, LIMIT = Math.pow(10, -1 / 20);
  const ACCENT = [255, 214, 110];
  const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${a})`;

  // Size the canvas to its box at the screen's pixel ratio; returns [ctx, width, height].
  function context(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 300, h = canvas.clientHeight || 130;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return [g, w, h];
  }

  // columns: oldest first, each [peak, rms, truePeak]; padded with silence on the left.
  // reference (optional, same shape): the reference measurement, drawn over the top as a thin
  // cool-white outline (peak) and a dotted one (RMS), so a change in the mix shows as a gap.
  // live (optional): { peak: Float32Array, pass: Int32Array, playhead } from OutputLogic.newTrail:
  // the live Main peak heard at each column, drawn as a bright line over the measured waveform,
  // with the playhead. That is the A/B: the static measurement against the mix as it plays now.
  function draw(canvas, columns, reference = null, live = null) {
    const [g, W, H] = context(canvas);
    const mid = H / 2, amp = H * 0.45;
    const pad = COLS - columns.length;
    const pick = (k) => Array.from({ length: COLS }, (_, i) => (i < pad ? 0 : columns[i - pad][k] ?? 0));
    const dx = W / (COLS - 1);

    g.clearRect(0, 0, W, H);
    g.fillStyle = '#14110a';
    g.fillRect(0, 0, W, H);

    // Grid: -3, -6, -12 dB either side; the centre line brighter
    g.fillStyle = rgba(ACCENT, 0.08);
    for (const db of [-3, -6, -12]) {
      const off = Math.pow(10, db / 20) * amp;
      g.fillRect(0, mid - off - 0.5, W, 1);
      g.fillRect(0, mid + off - 0.5, W, 1);
    }
    for (const q of [0.25, 0.5, 0.75]) g.fillRect(W * q - 0.5, 0, 1, H);
    g.fillStyle = rgba(ACCENT, 0.25);
    g.fillRect(0, mid - 0.5, W, 1);

    // The -1 dBTP line with a glow
    g.save();
    g.shadowColor = rgba(ACCENT, 0.9);
    g.shadowBlur = 6;
    g.fillStyle = '#fff3cf';
    g.fillRect(0, mid - LIMIT * amp - 0.75, W, 1.5);
    g.fillRect(0, mid + LIMIT * amp - 0.75, W, 1.5);
    g.restore();

    const area = (values) => {
      const y = (v, s) => Math.min(H + 2, Math.max(-2, mid - s * v * amp));
      const p = new Path2D();
      p.moveTo(0, y(values[0], 1));
      for (let i = 1; i < COLS; i++) p.lineTo(i * dx, y(values[i], 1));
      for (let i = COLS - 1; i >= 0; i--) p.lineTo(i * dx, y(values[i], -1));
      p.closePath();
      return p;
    };

    // Peak: translucent body, glowing outline
    const peak = area(pick(0));
    g.fillStyle = rgba(ACCENT, 0.16);
    g.fill(peak);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.strokeStyle = rgba(ACCENT, 0.1);
    g.lineWidth = 5;
    g.stroke(peak);
    g.strokeStyle = rgba(ACCENT, 0.18);
    g.lineWidth = 2.8;
    g.stroke(peak);
    g.strokeStyle = rgba(ACCENT, 1);
    g.lineWidth = 1.1;
    g.stroke(peak);

    // RMS: the denser body
    g.fillStyle = 'rgba(255,181,71,0.55)';
    g.fill(area(pick(1)));

    if (reference?.length) {
      const rpad = COLS - reference.length;
      const rpick = (k) => Array.from({ length: COLS }, (_, i) => (i < rpad ? 0 : reference[i - rpad][k] ?? 0));
      g.save();
      g.strokeStyle = 'rgba(207,224,255,0.85)';
      g.lineWidth = 1;
      g.stroke(area(rpick(0)));
      g.setLineDash([2, 3]);
      g.strokeStyle = 'rgba(207,224,255,0.5)';
      g.stroke(area(rpick(1)));
      g.restore();
    }

    if (live) {
      const yTop = (v) => Math.max(1, mid - v * amp), yBot = (v) => Math.min(H - 1, mid + v * amp);
      g.save();
      g.lineJoin = 'round';
      g.shadowColor = 'rgba(160,220,255,0.9)';
      g.shadowBlur = 5;
      g.strokeStyle = '#d8f0ff';
      g.lineWidth = 1.4;
      for (const y of [yTop, yBot]) {
        g.beginPath();
        let open = false;
        for (let i = 0; i < COLS; i++) {
          if (live.pass[i] < 0) { open = false; continue; }
          const x = i * dx, yy = y(live.peak[i]);
          if (open) g.lineTo(x, yy); else { g.moveTo(x, yy); open = true; }
        }
        g.stroke();
      }
      g.restore();
      if (live.playhead >= 0) {
        g.fillStyle = 'rgba(216,240,255,0.7)';
        g.fillRect(live.playhead * dx - 0.5, 0, 1, H);
      }
    }

    // Overs: true peak above -1 dBTP
    const tps = pick(2);
    g.fillStyle = 'rgba(255,122,89,0.45)';
    g.strokeStyle = '#ff8a66';
    g.lineWidth = 1;
    for (let i = 0; i < COLS; i++) {
      if (tps[i] > LIMIT) {
        const h = Math.min(30, 3 + 20 * Math.log10(tps[i] / LIMIT) * 3);
        g.fillRect(i * dx - dx / 2, 0, Math.max(dx, 2), h);
        g.strokeRect(i * dx - dx / 2 + 0.5, -1, Math.max(dx, 2) - 1, h + 0.5);
      }
    }
  }

  return { COLS, draw };
})();

globalThis.AnalyserScreen = AnalyserScreen;
