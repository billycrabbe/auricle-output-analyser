// Test signals for the live calibration and the reference checks, as 32-bit float stereo WAVs.
import { writeFileSync } from 'node:fs';

export function writeWav(path, sampleRate, left, right) {
  const n = left.length, data = Buffer.alloc(n * 8);
  for (let i = 0; i < n; i++) { data.writeFloatLE(left[i], i * 8); data.writeFloatLE(right[i], i * 8 + 4); }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 8, 28); h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([h, data]));
}

/** 1 kHz sine steps, the same on both sides: each `stepSeconds` long with `gapSeconds` of silence after. */
export const STEPS_DB = [-40, -30, -18, -12, -6];
export const FINE_STEPS_DB = [-70, -60, -50, -45, -35, -27, -24, -21, -15, -9];
export function steps(sampleRate = 48000, stepSeconds = 2.5, gapSeconds = 0.5, levels = STEPS_DB) {
  const STEPS_DB = levels;
  const per = Math.round(sampleRate * stepSeconds), gap = Math.round(sampleRate * gapSeconds);
  const n = (per + gap) * STEPS_DB.length, x = new Float32Array(n);
  STEPS_DB.forEach((db, s) => {
    const a = 10 ** (db / 20), o = s * (per + gap);
    for (let i = 0; i < per; i++) x[o + i] = a * Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
  });
  return { left: x, right: x, per, gap };
}

/** A music-like stereo signal: kick and snare hits, a chord pad and a bass line, quiet and loud sections. */
export function song(sampleRate = 48000, seconds = 240, seed = 7) {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const n = Math.round(sampleRate * seconds), L = new Float32Array(n), R = new Float32Array(n);
  const beat = sampleRate * 0.5; // 120 BPM
  const chords = [[220, 277.2, 329.6], [196, 246.9, 293.7], [174.6, 220, 261.6], [196, 246.9, 293.7]];
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate, bar = Math.floor(i / (beat * 4)), inBeat = i % beat, b = Math.floor(i / beat) % 4;
    const section = Math.floor(t / 30) % 4; // 30 s sections: quiet, build, loud, breakdown
    const g = 0.7 * [0.35, 0.6, 1, 0.45][section];
    const kick = Math.exp(-inBeat / (sampleRate * 0.08)) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-inBeat / (sampleRate * 0.02))) * inBeat / sampleRate);
    const snare = b % 2 === 1 ? Math.exp(-inBeat / (sampleRate * 0.06)) * rand() * 0.6 : 0;
    const ch = chords[bar % 4];
    let padL = 0, padR = 0;
    ch.forEach((f, k) => { padL += Math.sin(2 * Math.PI * f * t + k); padR += Math.sin(2 * Math.PI * f * 1.003 * t + 2 * k); });
    const bass = Math.sin(2 * Math.PI * (ch[0] / 2) * t) * (0.6 + 0.4 * Math.exp(-inBeat / (sampleRate * 0.2)));
    const hat = rand() * Math.exp(-(i % (beat / 2)) / (sampleRate * 0.01)) * 0.2;
    L[i] = g * (0.45 * kick + 0.25 * snare + 0.06 * padL + 0.18 * bass + hat * 0.8);
    R[i] = g * (0.45 * kick + 0.25 * snare + 0.06 * padR + 0.18 * bass + hat * 1.1);
  }
  return { left: L, right: R };
}
