// The panel's logic against Luna.MockEngine: no LUNA needed. `npm test`.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna;
await import('../measure.js');
await import('../logic.js');
const L = globalThis.OutputLogic;
const M = globalThis.AnalyserMeasure;

async function connected() {
  const engine = new Luna.MockEngine();
  engine.addSession('s', { name: 'Song', tracks: ['Vocal', 'Bass'] });
  await engine.settled();
  engine.addNode('/gui/add_ons/com.auricleaudio.outputanalyser'); // installed, so LUNA serves it files
  const luna = await Luna.connect({ port_: engine.port() });
  const session = await luna.session();
  await session.ready();
  return { engine, luna, session };
}

function wavOf(sampleRate, seconds, amp) {
  const n = Math.round(sampleRate * seconds), data = Buffer.alloc(n * 8);
  for (let i = 0; i < n; i++) { const v = amp * Math.sin((2 * Math.PI * 1000 * i) / sampleRate); data.writeFloatLE(v, i * 8); data.writeFloatLE(v, i * 8 + 4); }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 8, 28);
  h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  const b = Buffer.concat([h, data]);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

/** Finish the first render the engine starts, after reporting some progress. */
async function finishRenders(engine, state = 'completed') {
  for (let i = 0; i < 200; i++) {
    const [uid] = engine.children('/renders');
    if (uid) {
      engine.finishRender(uid, { percent: 40 });
      await engine.settled();
      engine.finishRender(uid, { state });
      return uid;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('no render started');
}

describe("LUNA's Main meter scale (measured in LUNA)", () => {
  it('maps the measured points exactly, both ways', () => {
    for (const [db, pos] of L.METER_TAPER) {
      expect(L.dbToMeter(db)).toBeCloseTo(pos, 5);
      if (pos > 0) expect(L.meterToDb(pos)).toBeCloseTo(db, 3);
    }
    expect(L.meterToDb(0.81818)).toBeCloseTo(-6, 2); // a -6 dBFS sine
    expect(L.meterToDb(0)).toBe(-Infinity);
    expect(L.meterToDb(1)).toBe(0);
    expect(L.meterToDb(0.5)).toBeGreaterThan(-18);
    expect(L.meterToDb(0.5)).toBeLessThan(-15);
  });

  it('is monotonic', () => {
    let last = -Infinity;
    for (let p = 0.001; p <= 1; p += 0.001) { const d = L.meterToDb(p); expect(d).toBeGreaterThanOrEqual(last); last = d; }
  });

  it('follows the Main meter: level, a 1.5 s hold, the highest level and clip', () => {
    const s = L.newMeterState();
    L.pushMeter(s, [0.8, 0.6], [0, 0], 0);
    L.pushMeter(s, [0.5, 0.5], [0, 0], 1000);
    expect(s.level).toEqual([0.5, 0.5]);
    expect(s.hold).toEqual([0.8, 0.6]);
    L.pushMeter(s, [0.4, 0.4], [0, 1], 1600);
    expect(s.hold).toEqual([0.4, 0.4]);
    expect(s.max).toBe(0.8);
    expect(s.clip).toBe(true);
    L.pushMeter(s, [0.3], [], 1700); // mono shows on both sides
    expect(s.level).toEqual([0.3, 0.3]);
  });

  it("subscribes to the master bus's meter", async () => {
    const { engine, session } = await connected();
    const seen = [];
    const meter = session.master.meter;
    meter.onChange(() => seen.push(meter.level.value));
    await engine.settled(); // subscribed
    engine.setValue(meter.path, 'level', [0.81818, 0.63636]);
    await engine.settled();
    await new Promise((r) => setTimeout(r, 50));
    expect(seen, JSON.stringify(seen)).toContainEqual([0.81818, 0.63636]);
  });
});

describe('Measure Main', () => {
  it('bounces Main offline, reads the file LUNA serves, and measures it', async () => {
    const { engine, luna, session } = await connected();
    const path = L.bouncePath(luna, 'MacIntel');
    expect(path).toBe('/tmp/Output Analyser - Main.wav');
    engine.mediaFiles[path] = true;
    const stages = [];
    const run = L.measureMain(luna, session, {
      readBytes: async () => wavOf(44100, 3, 0.5),
      onStage: (stage, p) => stages.push([stage, Math.round(p * 100)]),
    });
    await finishRenders(engine);
    const m = await run;

    expect(engine.mediaServed).toEqual([{ addOnId: 'com.auricleaudio.outputanalyser', path }]);
    expect(m.range).toBeNull(); // no selection: the whole session
    expect(m.realTime).toBe(false);
    expect(20 * Math.log10(m.result.samplePeak)).toBeCloseTo(-6.02, 1);
    expect(m.result.sampleRate).toBe(44100);
    expect(stages.map((s) => s[0])).toEqual(expect.arrayContaining(['bounce', 'read', 'measure']));
    expect(stages).toContainEqual(['bounce', 40]);
    expect(stages.at(-1)).toEqual(['measure', 100]);
  });

  it('labels a timeline selection, which LUNA bounces instead of the whole session', async () => {
    const { engine, luna, session } = await connected();
    engine.setValue(`/sessions/${session.uid}/contexts/main`, 'selection_start', 0);
    engine.setValue(`/sessions/${session.uid}/contexts/main`, 'selection_stop', 4 * Luna.TICKS_PER_BEAT);
    await engine.settled();
    expect(L.selection(session)).toEqual({ startTick: 0, stopTick: 4 * Luna.TICKS_PER_BEAT });
    engine.mediaFiles[L.bouncePath(luna, 'MacIntel')] = true;
    const run = L.measureMain(luna, session, { readBytes: async () => wavOf(48000, 1, 0.1) });
    await finishRenders(engine);
    expect((await run).range).toEqual({ startTick: 0, stopTick: 4 * Luna.TICKS_PER_BEAT });
  });

  it('says when LUNA aborts the bounce', async () => {
    const { engine, luna, session } = await connected();
    const run = L.measureMain(luna, session, { readBytes: async () => wavOf(48000, 1, 0.1) });
    await finishRenders(engine, 'aborted');
    await expect(run).rejects.toBeTruthy();
  });

  it('can be stopped while bouncing', async () => {
    const { luna, session } = await connected();
    const abort = new AbortController();
    const run = L.measureMain(luna, session, { signal: abort.signal, onStage: (stage) => stage === 'bounce' && abort.abort() });
    await expect(run).rejects.toBeTruthy();
  });

  it('turns a result into readings, and keeps a small copy for the panel to show again', async () => {
    const result = await M.measure(M.parseWav(wavOf(48000, 5, 0.5)));
    const r = L.readings(result);
    expect(r.samplePeakDb).toBeCloseTo(-6.02, 1);
    expect(r.integrated).toBeCloseTo(-6.02 + 0, 0); // 1 kHz stereo sine: about its RMS + 3 dB, -6 LUFS
    expect(r.plr).toBeCloseTo(r.truePeakDb - r.integrated, 6);
    expect(r).not.toHaveProperty('stream');
    const kept = L.summary({ result, range: null, realTime: false, bounceSeconds: 1 }, 123);
    expect(kept.result.columns.length).toBe(L.SCREEN_COLUMNS);
    expect(kept.when).toBe(123);
    expect(JSON.parse(JSON.stringify(kept)).result.integrated).toBe(result.integrated);
  });
});

describe('the reference', () => {
  const kept = (range, seconds, integrated) => ({ range, when: 1, result: { seconds, integrated, columns: [[0.5, 0.2, 0.5]] } });

  it('is kept in the session, replaced and cleared', async () => {
    const { session } = await connected();
    expect(await L.loadReference(session)).toBeNull();
    await L.saveReference(session, kept(null, 200, -14));
    expect((await L.loadReference(session)).result.integrated).toBe(-14);
    await L.saveReference(session, kept(null, 200, -12));
    expect((await L.loadReference(session)).result.integrated).toBe(-12);
    await L.clearReference(session);
    expect(await L.loadReference(session)).toBeNull();
  });

  it('compares only the same range and length', () => {
    const sel = { startTick: 0, stopTick: 960 };
    expect(L.comparable(kept(null, 200), kept(null, 200.3)).ok).toBe(true);
    expect(L.comparable(kept(null, 200), kept(null, 203)).why).toMatch(/length/);
    expect(L.comparable(kept(sel, 10), kept(null, 10)).why).toMatch(/selection/);
    expect(L.comparable(kept(sel, 10), kept({ startTick: 0, stopTick: 961 }, 10)).ok).toBe(false);
    expect(L.comparable(kept(sel, 10), kept({ ...sel }, 10)).ok).toBe(true);
  });

  it('gives now minus reference', () => {
    const d = L.deltas({ integrated: -13.2, truePeakDb: -0.8, lra: null }, { integrated: -14, truePeakDb: -1.5, lra: 6 });
    expect(d.integrated).toBeCloseTo(0.8, 6);
    expect(d.truePeakDb).toBeCloseTo(0.7, 6);
    expect(d.lra).toBeNull();
  });
});

describe('the live peak average (peak-based, not LUFS)', () => {
  it('averages the meter in power over 3 s and falls to silence', () => {
    const s = L.newMeterState();
    const at = (db) => [L.dbToMeter(db), L.dbToMeter(db)];
    for (let t = 0; t <= 3000; t += 34) L.pushMeter(s, at(-12), [], t);
    expect(L.peakAverage(s, 3000)).toBeCloseTo(-12, 0);
    for (let t = 3034; t <= 4500; t += 34) L.pushMeter(s, at(-18), [], t); // half the window at -18
    const avg = L.peakAverage(s, 4500);
    expect(avg).toBeLessThan(-12);
    expect(avg).toBeGreaterThan(-18);
    expect(L.peakAverage(s, 9000)).toBe(-Infinity); // no pushes: silence
  });
});

describe('redraws when the page gets no animation frames (a hidden WebKit page, as in LUNA)', () => {
  it('draws on a timer when requestAnimationFrame never fires, once per request burst', async () => {
    let draws = 0;
    const request = L.coalesce(() => draws++, { raf: () => 1, caf: () => {}, ms: 10 }); // frames never come
    request(); request(); request();
    await new Promise((r) => setTimeout(r, 40));
    expect(draws).toBe(1);
    request();
    await new Promise((r) => setTimeout(r, 40));
    expect(draws).toBe(2);
  });

  it('draws on the frame when frames come, and not again on the timer', async () => {
    let draws = 0, frame;
    const request = L.coalesce(() => draws++, { raf: (f) => { frame = f; return 7; }, caf: () => {}, ms: 10 });
    request();
    frame();
    await new Promise((r) => setTimeout(r, 40));
    expect(draws).toBe(1);
  });
});

describe('live over the measurement (A/B)', () => {
  const kept = { startSeconds: 10, result: { seconds: 264 } }; // one column per second

  it('places the playhead in the measured range', () => {
    expect(L.columnAt(kept, 10)).toBe(0);
    expect(L.columnAt(kept, 10 + 100.5)).toBe(100);
    expect(L.columnAt(kept, 9.9)).toBe(-1);
    expect(L.columnAt(kept, 10 + 264)).toBe(-1);
    expect(L.columnAt(null, 20)).toBe(-1);
  });

  it('keeps the loudest live peak per column, and starts a column over on a new pass', () => {
    const t = L.newTrail();
    L.trailPush(t, 5, 0.3, 1); L.trailPush(t, 5, 0.6, 1); L.trailPush(t, 5, 0.4, 1);
    expect(t.peak[5]).toBeCloseTo(0.6, 6);
    L.trailPush(t, 5, 0.2, 2);
    expect(t.peak[5]).toBeCloseTo(0.2, 6);
    L.trailPush(t, -1, 1, 2); // outside: ignored
  });

  it('scrolls live history at one column per 100 ms', () => {
    const h = L.newHistory(4);
    for (let ms = 0; ms < 1000; ms += 33) L.historyPush(h, ms / 1000, ms);
    expect(h.cols.length).toBe(4);
    expect(h.cols[3][0]).toBeGreaterThan(h.cols[0][0]);
  });
});
