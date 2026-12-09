// Output Analyser: everything with no DOM, so tests can run it against Luna.MockEngine.
//
// No plugin. A LUNA Add On gets no live audio, so the panel has two sources:
//   1. LUNA's own Main meter (session.master.meter), live while LUNA plays: per-channel level,
//      held peak and clip, about 30 pushes a second. Its 0..1 scale is LUNA's meter taper, which
//      METER_TAPER below maps to dBFS (measured in LUNA, see the table).
//   2. "Measure Main": LUNA bounces its Main output offline to a WAV (session.bounceMain), LUNA
//      serves that file to this page, and measure.js runs the analyser's maths on it: the same
//      readout as auricle's plugins (Heliopause, auricle Analyser) (loudness, true peak, PLR, correlation, waveform),
//      for the whole session or the timeline selection.

const ADD_ON_ID = 'com.auricleaudio.outputanalyser';

// LUNA's Main meter: where a steady 1 kHz sine at each level sits on the meter's 0..1 scale.
// Measured on LUNA (macOS, 44.1 kHz engine) on 2026-12-08 with tests/live/calibrate*.mjs, the
// level and held peak alike. -70 dBFS reads 0 (below the meter's floor); 0 dBFS is not measured
// (no tone was played that loud): 1.0 continues the -21..-6 dB slope, 1/33 per dB, exactly.
// Between points the scale is read linearly in dB, so in-between values are approximate.
const METER_TAPER = [
  [-60, 0], [-50, 0.06494], [-45, 0.1], [-40, 0.14545], [-35, 0.19192], [-30, 0.24243], [-27, 0.27273],
  [-24, 0.31818], [-21, 0.36364], [-18, 0.45454], [-15, 0.54545], [-12, 0.63636], [-9, 0.72727], [-6, 0.81818], [0, 1],
];

const OutputLogic = {
  ADD_ON_ID,
  METER_TAPER,
  SCREEN_COLUMNS: 264,

  /** LUNA meter position (0..1) to dBFS; -Infinity at the floor. Above 1, past 0 dBFS on the same slope. */
  meterToDb(pos) {
    if (!(pos > 0)) return -Infinity;
    const t = METER_TAPER;
    if (pos >= 1) return (pos - 1) * 33;
    for (let i = 1; i < t.length; i++) {
      const [d0, p0] = t[i - 1], [d1, p1] = t[i];
      if (pos <= p1) return d0 + ((pos - p0) / (p1 - p0)) * (d1 - d0);
    }
    return 0;
  },

  /** dBFS to LUNA's meter position (0..1), for drawing a scale. */
  dbToMeter(db) {
    const t = METER_TAPER;
    if (db <= t[0][0]) return 0;
    if (db >= 0) return 1;
    for (let i = 1; i < t.length; i++) {
      const [d0, p0] = t[i - 1], [d1, p1] = t[i];
      if (db <= d1) return p0 + ((db - d0) / (d1 - d0)) * (p1 - p0);
    }
    return 1;
  },

  /** Where the bounce goes: one file, written over by each measurement. */
  bouncePath(luna, platform = globalThis.navigator?.platform ?? 'Mac') {
    if (/win/i.test(platform)) {
      const dir = luna.gui.sessionStoragePath?.value;
      if (dir) return `${dir}\\Output Analyser - Main.wav`;
    }
    return '/tmp/Output Analyser - Main.wav';
  },

  /** The timeline selection as { startTick, stopTick }, or null when there is none. */
  selection(session) {
    const c = session.context;
    const a = c?.selectionStart.value, b = c?.selectionStop.value;
    return typeof a === 'number' && typeof b === 'number' && b > a ? { startTick: a, stopTick: b } : null;
  },

  /**
   * Bounce Main, read the file back and measure it. LUNA renders the timeline selection, or the
   * whole session when there is none. `onStage(stage, progress 0..1, extra)` follows it:
   * 'bounce' (with { realTime, secondsLeft }), 'read', 'measure'. Abort with `signal`.
   * Resolves to { result, range, realTime, bounceSeconds, path }.
   */
  async measureMain(luna, session, { onStage = () => {}, signal, readBytes = OutputLogic.readBytes, measure = globalThis.AnalyserMeasure } = {}) {
    const path = OutputLogic.bouncePath(luna);
    const range = OutputLogic.selection(session);
    const started = Date.now();
    onStage('bounce', 0, { realTime: false });
    if (signal?.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
    const { render } = await session.bounceMain({ outputPath: path, name: 'Output Analyser' });
    const realTime = render.isOffline.value === false;
    const report = () => onStage('bounce', render.progress.value ?? 0, { realTime, secondsLeft: render.timeRemaining.value });
    const off = render.progress.onChange(report);
    const stop = () => void render.abort().catch(() => {});
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
    try {
      report();
      await render.done(6 * 60 * 60 * 1000);
    } finally {
      off();
      signal?.removeEventListener('abort', stop);
    }
    if (signal?.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
    const bounceSeconds = (Date.now() - started) / 1000;

    onStage('read', 0);
    const url = await luna.gui.serveMediaFile(ADD_ON_ID, path);
    const bytes = await readBytes(url);
    onStage('measure', 0);
    const audio = measure.parseWav(bytes);
    const result = await measure.measure(audio, { signal, onProgress: (p) => onStage('measure', p) });
    return { result, range, realTime, bounceSeconds, path };
  },

  /** The page's way to read a served file (XMLHttpRequest works on every LUNA, fetch not before 3.1.2 on Windows). */
  readBytes(url) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.responseType = 'arraybuffer';
      xhr.onload = () => (xhr.response ? resolve(xhr.response) : reject(new Error('could not read the bounce')));
      xhr.onerror = () => reject(new Error('could not read the bounce'));
      xhr.send();
    });
  },

  /** The numbers the panel shows from a measurement (measure.js result). */
  readings(result) {
    const toDb = (v) => (v > 0 ? 20 * Math.log10(v) : null);
    const integrated = result.integrated ?? null;
    const tp = toDb(result.truePeak);
    return {
      integrated,
      shortTermMax: result.shortTermMax ?? null,
      momentaryMax: result.momentaryMax ?? null,
      shortTermMaxAt: result.shortTermMaxAt ?? null,
      lra: result.lra ?? null,
      seconds: result.seconds,
      truePeakDb: tp,
      samplePeakDb: toDb(result.samplePeak),
      plr: integrated !== null && tp !== null ? tp - integrated : null,
      peakDb: result.peak.map(toDb),
      rmsDb: result.rms.map(toDb),
      correlation: result.correlation ?? null,
      correlationMin: result.correlationMin ?? null,
    };
  },

  /** What is kept between openings of the panel, per session: the result without its 20 ms columns. */
  summary(measured, when = Date.now()) {
    const { columns, ...rest } = measured.result;
    return { ...measured, result: { ...rest, columns: globalThis.AnalyserMeasure.fitColumns(columns, OutputLogic.SCREEN_COLUMNS) }, when };
  },

  /**
   * The live meter: LUNA's level per side, our own hold (1.5 s, then it falls with the level),
   * the highest level since `resetMax` and LUNA's clip flags.
   */
  pushMeter(state, level, clip, nowMs) {
    for (let ch = 0; ch < 2; ch++) {
      const v = level[ch] ?? level[0] ?? 0;
      state.level[ch] = v;
      if (v >= state.hold[ch] || nowMs - state.holdAt[ch] > 1500) { state.hold[ch] = v; state.holdAt[ch] = nowMs; }
      if (v > state.max) state.max = v;
      if (clip?.[ch] ?? clip?.[0]) state.clip = true;
    }
    OutputLogic.notePeak(state, nowMs);
    return state;
  },
  /**
   * One redraw per frame, that still happens when frames stop. WebKit gives a page it counts as
   * hidden no animation frames at all (LUNA's panel can be such a page), while the SDK keeps
   * delivering onChange on a 100 ms timer. A redraw waiting only on requestAnimationFrame then
   * never comes: the live meter froze in LUNA. So each request also arms a timer; whichever
   * fires first draws, once.
   */
  coalesce(fn, { raf = globalThis.requestAnimationFrame?.bind(globalThis), caf = globalThis.cancelAnimationFrame?.bind(globalThis), ms = 50 } = {}) {
    let pending = false, frame, timer;
    const run = () => {
      if (!pending) return;
      pending = false;
      if (frame !== undefined) caf?.(frame);
      clearTimeout(timer);
      frame = timer = undefined;
      fn();
    };
    return () => {
      if (pending) return;
      pending = true;
      if (raf) frame = raf(run);
      timer = setTimeout(run, ms);
    };
  },

  // -------------------------------------------------------------------------------------------
  // Live over the measurement (A/B): while LUNA plays, each Main meter push is placed at the
  // playhead's spot in the measured range, so the screen can draw the live peak over the static
  // measured waveform, column for column. Columns are the screen's (SCREEN_COLUMNS over the
  // measured length). A column heard again on a later pass starts over.

  newTrail(columns = OutputLogic.SCREEN_COLUMNS) {
    return { peak: new Float32Array(columns), pass: new Int32Array(columns).fill(-1), current: 0 };
  },
  /** The screen column for `seconds` on the timeline, or -1 outside the measured range. */
  columnAt(kept, seconds, columns = OutputLogic.SCREEN_COLUMNS) {
    if (!kept) return -1;
    const t = seconds - (kept.startSeconds ?? 0);
    const len = kept.result.seconds;
    if (!(t >= 0) || !(t < len) || !(len > 0)) return -1;
    return Math.min(columns - 1, Math.floor((t / len) * columns));
  },
  /** Note a live peak (linear) at a column during pass `pass` (bump it each time play starts). */
  trailPush(trail, column, linear, pass) {
    if (column < 0 || column >= trail.peak.length) return;
    if (trail.pass[column] !== pass) { trail.pass[column] = pass; trail.peak[column] = 0; }
    if (linear > trail.peak[column]) trail.peak[column] = linear;
  },

  // Live history with nothing measured: the screen scrolls, one column per 100 ms (26 s shown)
  newHistory(columns = OutputLogic.SCREEN_COLUMNS) {
    return { cols: [], columns, at: 0, open: 0 };
  },
  historyPush(h, linear, nowMs, stepMs = 100) {
    if (!h.cols.length || nowMs - h.at >= stepMs) {
      h.cols.push([linear, 0, linear]);
      if (h.cols.length > h.columns) h.cols.shift();
      h.at = nowMs;
    } else {
      const c = h.cols[h.cols.length - 1];
      if (linear > c[0]) { c[0] = linear; c[2] = linear; }
    }
  },

  newMeterState() {
    return { level: [0, 0], hold: [0, 0], holdAt: [0, 0], max: 0, clip: false, recent: [] };
  },

  /**
   * A peak-based running level, NOT loudness: the power average of LUNA's (peak-reading) Main
   * meter, louder side, over the last `windowMs`. Pushes stop on silence, so a gap counts as
   * silence and an empty window reads -Infinity. Call after pushMeter, and on a timer.
   */
  peakAverage(state, nowMs, windowMs = 3000) {
    const r = state.recent;
    while (r.length && nowMs - r[0][0] > windowMs) r.shift();
    if (!r.length) return -Infinity;
    // Each push stands for the time until the next one (at most 100 ms: longer is silence)
    let sum = 0;
    for (let i = 0; i < r.length; i++) {
      const until = i + 1 < r.length ? r[i + 1][0] : nowMs;
      sum += Math.pow(10, r[i][1] / 10) * Math.min(100, Math.max(0, until - r[i][0]));
    }
    return sum > 0 ? 10 * Math.log10(sum / windowMs) : -Infinity;
  },
  notePeak(state, nowMs) {
    state.recent.push([nowMs, OutputLogic.meterToDb(Math.max(state.level[0], state.level[1]))]);
    if (state.recent.length > 400) state.recent.shift();
  },

  // -------------------------------------------------------------------------------------------
  // The reference: one kept measurement per session, in the session itself (session storage,
  // not undoable), so it travels with the session. Later measurements are compared with it.

  REF_CONTEXT: `${ADD_ON_ID}.reference`,

  async loadReference(session) {
    const store = session.storage.context(OutputLogic.REF_CONTEXT);
    await store.load();
    const v = store.value('reference', 'measurement').value;
    return v && typeof v === 'object' && v.result ? v : null;
  },
  async saveReference(session, kept) {
    const store = session.storage.context(OutputLogic.REF_CONTEXT);
    await store.load();
    if (store.value('reference', 'measurement').value === undefined) await store.add('reference', 'measurement', kept);
    else await store.set('reference', 'measurement', kept);
  },
  async clearReference(session) {
    const store = session.storage.context(OutputLogic.REF_CONTEXT);
    await store.load();
    if (store.records.value?.includes('reference')) await store.remove('reference');
  },

  /**
   * Whether a measurement can be compared with the reference: the same range (both the whole
   * session, or the same selection) and the same length within 0.5 s. `why` says what differs.
   */
  comparable(kept, ref) {
    if (!kept || !ref) return { ok: false, why: null };
    const a = kept.range, b = ref.range;
    if (!a !== !b) return { ok: false, why: a ? 'This is a selection; the reference is the whole session.' : 'This is the whole session; the reference is a selection.' };
    if (a && (a.startTick !== b.startTick || a.stopTick !== b.stopTick)) return { ok: false, why: 'The selection is not the one the reference measured.' };
    const d = kept.result.seconds - ref.result.seconds;
    if (Math.abs(d) > 0.5) return { ok: false, why: `The length differs from the reference by ${Math.abs(d).toFixed(1)} s.` };
    return { ok: true, why: null };
  },

  /** Now minus reference, per reading; null where either is missing. */
  deltas(now, ref) {
    const out = {};
    for (const k of ['integrated', 'shortTermMax', 'momentaryMax', 'lra', 'truePeakDb', 'samplePeakDb', 'plr', 'correlation', 'correlationMin']) {
      const a = now?.[k], b = ref?.[k];
      out[k] = Number.isFinite(a) && Number.isFinite(b) ? a - b : null;
    }
    return out;
  },
};

globalThis.OutputLogic = OutputLogic;
