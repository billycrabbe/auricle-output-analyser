// The measurement maths (measure.js): EBU test cases, true peak between samples, WAV formats.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { song, writeWav } from './live/signals.mjs';

await import('../measure.js');
const M = globalThis.AnalyserMeasure;
const db = (x) => 20 * Math.log10(x);

function stereo(sampleRate, seconds, fn) {
  const n = Math.round(sampleRate * seconds), samples = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const [l, r] = fn(i / sampleRate, i); samples[2 * i] = l; samples[2 * i + 1] = r; }
  return { sampleRate, channels: 2, frames: n, samples };
}
const sine = (dbfs, hz = 1000, phase = 0) => (t) => { const v = 10 ** (dbfs / 20) * Math.sin(2 * Math.PI * hz * t + phase); return [v, v]; };

describe('loudness (EBU Tech 3341)', () => {
  it('case 1: 1 kHz at -23 dBFS in both channels reads -23 LUFS', async () => {
    const r = await M.measure(stereo(48000, 20, sine(-23)));
    expect(r.integrated).toBeCloseTo(-23, 1);
    expect(r.momentaryMax).toBeCloseTo(-23, 1);
    expect(r.shortTermMax).toBeCloseTo(-23, 1);
    expect(r.lra).toBeLessThan(0.1);
  });

  it('case 2: -33 dBFS reads -33 LUFS, at 44.1 kHz too', async () => {
    expect((await M.measure(stereo(48000, 20, sine(-33)))).integrated).toBeCloseTo(-33, 1);
    expect((await M.measure(stereo(44100, 20, sine(-33)))).integrated).toBeCloseTo(-33, 1);
  });

  it('case 3: the relative gate (10 s at -36, 60 s at -23, 10 s at -36 reads -23)', async () => {
    const r = await M.measure(stereo(48000, 80, (t) => sine(t >= 10 && t < 70 ? -23 : -36)(t)));
    expect(r.integrated).toBeCloseTo(-23, 1);
  });

  it('says where the loudest 3 seconds end', async () => {
    const r = await M.measure(stereo(48000, 30, (t) => sine(t >= 12 && t < 18 ? -10 : -30)(t)));
    expect(r.shortTermMaxAt).toBeGreaterThanOrEqual(15);
    expect(r.shortTermMaxAt).toBeLessThanOrEqual(18.1);
  });

  it('too little audio for a reading is null, not a number', async () => {
    const r = await M.measure(stereo(48000, 0.2, sine(-20)));
    expect(r.integrated).toBeNull();
    expect(r.shortTermMax).toBeNull();
  });
});

describe('peaks, levels and correlation', () => {
  it('finds a true peak 3 dB above the samples (fs/4 sine at 45 degrees)', async () => {
    const r = await M.measure(stereo(48000, 1, sine(0, 12000, Math.PI / 4)));
    expect(db(r.samplePeak)).toBeCloseTo(-3.01, 1);
    expect(db(r.truePeak)).toBeGreaterThan(-0.1);
    expect(db(r.truePeak)).toBeLessThan(0.1);
    expect(r.oversampling).toBe(4);
  });

  it('measures peak and RMS per side', async () => {
    const r = await M.measure(stereo(48000, 2, (t) => [0.5 * Math.sin(2 * Math.PI * 1000 * t), 0.25 * Math.sin(2 * Math.PI * 1000 * t)]));
    expect(db(r.peak[0])).toBeCloseTo(-6.02, 1);
    expect(db(r.peak[1])).toBeCloseTo(-12.04, 1);
    expect(db(r.rms[0])).toBeCloseTo(-9.03, 1);
  });

  it('reads correlation +1 for the same signal, -1 for one side inverted, and none for silence', async () => {
    expect((await M.measure(stereo(48000, 2, sine(-12)))).correlation).toBeCloseTo(1, 3);
    const inv = await M.measure(stereo(48000, 2, (t) => { const [l] = sine(-12)(t); return [l, -l]; }));
    expect(inv.correlation).toBeCloseTo(-1, 3);
    expect(inv.correlationMin).toBeCloseTo(-1, 2);
    expect((await M.measure(stereo(48000, 2, () => [0, 0]))).correlation).toBeNull();
  });

  it('treats NaN and Inf as silence', async () => {
    const r = await M.measure(stereo(48000, 1, (t, i) => (i === 100 ? [NaN, Infinity] : sine(-20)(t))));
    expect(Number.isFinite(r.truePeak)).toBe(true);
    expect(db(r.samplePeak)).toBeCloseTo(-20, 1);
  });

  it('makes a 20 ms waveform column and fits them to the screen', async () => {
    const r = await M.measure(stereo(48000, 2, sine(-6)));
    expect(r.columns).toHaveLength(100);
    expect(db(r.columns[50][0])).toBeCloseTo(-6, 1);
    const fit = M.fitColumns(r.columns, 10);
    expect(fit).toHaveLength(10);
    expect(fit[3][1]).toBeCloseTo(r.columns[30][1], 5);
  });

  it('can be stopped', async () => {
    const abort = new AbortController();
    const run = M.measure(stereo(48000, 5, sine(-20)), { signal: abort.signal, chunkFrames: 4800, onProgress: () => abort.abort() });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('WAV files', () => {
  const header = (format, bits, channels, rate, dataBytes, extensible = false) => {
    const fmtSize = extensible ? 40 : 16, h = Buffer.alloc(20 + fmtSize + 8);
    h.write('RIFF', 0); h.writeUInt32LE(12 + fmtSize + 8 + dataBytes, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(fmtSize, 16); h.writeUInt16LE(extensible ? 0xfffe : format, 20); h.writeUInt16LE(channels, 22);
    h.writeUInt32LE(rate, 24); h.writeUInt32LE((rate * channels * bits) / 8, 28); h.writeUInt16LE((channels * bits) / 8, 32); h.writeUInt16LE(bits, 34);
    if (extensible) { h.writeUInt16LE(22, 36); h.writeUInt16LE(bits, 38); h.writeUInt16LE(format, 44); }
    h.write('data', 20 + fmtSize); h.writeUInt32LE(dataBytes, 24 + fmtSize);
    return h;
  };

  it('reads 32-bit float, extensible float, and 16 and 24-bit PCM', () => {
    const f = Buffer.alloc(8); f.writeFloatLE(0.5, 0); f.writeFloatLE(-0.25, 4);
    expect([...M.parseWav(Buffer.concat([header(3, 32, 2, 48000, 8), f])).samples]).toEqual([0.5, -0.25]);
    expect([...M.parseWav(Buffer.concat([header(3, 32, 2, 44100, 8, true), f])).samples]).toEqual([0.5, -0.25]);
    const p16 = Buffer.alloc(4); p16.writeInt16LE(16384, 0); p16.writeInt16LE(-32768, 2);
    expect([...M.parseWav(Buffer.concat([header(1, 16, 2, 48000, 4), p16])).samples]).toEqual([0.5, -1]);
    const p24 = Buffer.from([0x00, 0x00, 0x40, 0x00, 0x00, 0xc0]);
    const w = M.parseWav(Buffer.concat([header(1, 24, 1, 96000, 6), p24]));
    expect([...w.samples]).toEqual([0.5, -0.5]);
    expect(w).toMatchObject({ channels: 1, sampleRate: 96000, frames: 2 });
  });

  it('refuses what is not a WAV', () => {
    expect(() => M.parseWav(Buffer.from('not a wav file at all'))).toThrow(/not a WAV/);
  });
});
