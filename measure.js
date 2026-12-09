// Output Analyser: the measurement maths, in plain JavaScript (no DOM, no LUNA), so the
// page runs it on a bounce of LUNA's Main output and Node runs it in the tests.
//
// A line-for-line port of the meters auricle's plugins share (Heliopause, auricle Analyser:
// Source/analysis/ in the auricle Analyser repo): LoudnessMeter.h (BS.1770 / EBU R128), TruePeak.h (4x at 44.1/48 kHz,
// 2x above, parabolic refinement) and the waveform columns of AnalysisEngine.h. The C++ tool
// Tests/OfflineReference.cpp runs those headers on the same WAV, and tests/reference.test.js
// checks the two agree.
//
// One difference, because this measures a whole file at once rather than a live stream: true
// peak also looks past the last sample (the plugin reports each sample 16 samples late, so its
// last 16 samples are still pending when the audio stops).

const AnalyserMeasure = (() => {
  // ---------------------------------------------------------------------------------------------
  // WAV files: RIFF or RF64, 32-bit float or 16/24/32-bit PCM, plain or extensible. LUNA's
  // bounce writes 32-bit float at the engine's sample rate.

  function parseWav(buffer) {
    const bytes = buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const view = new DataView(bytes);
    const tag = (at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
    if (bytes.byteLength < 12 || !['RIFF', 'RF64'].includes(tag(0)) || tag(8) !== 'WAVE') throw new Error('not a WAV file');

    let format = 0, channels = 0, sampleRate = 0, bits = 0, dataSize64 = null;
    for (let at = 12; at + 8 <= bytes.byteLength;) {
      const id = tag(at);
      let size = view.getUint32(at + 4, true);
      const body = at + 8;
      if (id === 'ds64') dataSize64 = view.getUint32(body + 8, true) + view.getUint32(body + 12, true) * 2 ** 32;
      if (id === 'fmt ') {
        format = view.getUint16(body, true);
        channels = view.getUint16(body + 2, true);
        sampleRate = view.getUint32(body + 4, true);
        bits = view.getUint16(body + 14, true);
        if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
      }
      if (id === 'data') {
        if (size === 0xffffffff && dataSize64 !== null) size = dataSize64;
        size = Math.min(size, bytes.byteLength - body);
        if (!channels || !sampleRate) throw new Error('WAV file has no format chunk');
        const width = bits / 8;
        const frames = Math.floor(size / (width * channels));
        const n = frames * channels;
        let samples;
        if (format === 3 && bits === 32) {
          samples = body % 4 === 0 ? new Float32Array(bytes, body, n) : new Float32Array(bytes.slice(body, body + n * 4));
        } else if (format === 1 && (bits === 16 || bits === 24 || bits === 32)) {
          samples = new Float32Array(n);
          for (let i = 0, p = body; i < n; i++, p += width) {
            samples[i] = bits === 16 ? view.getInt16(p, true) / 32768
              : bits === 32 ? view.getInt32(p, true) / 2147483648
              : ((view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getInt8(p + 2) << 16)) / 8388608);
          }
        } else {
          throw new Error(`unsupported WAV format ${format}, ${bits} bit`);
        }
        return { sampleRate, channels, frames, samples }; // samples interleaved
      }
      at = body + size + (size & 1);
    }
    throw new Error('WAV file has no data');
  }

  // ---------------------------------------------------------------------------------------------
  // BS.1770 loudness (LoudnessMeter.h)

  const ABSOLUTE_GATE = -70, HIST_LOW = -70, HIST_HIGH = 10, BIN_WIDTH = 0.01;
  const BINS = Math.ceil((HIST_HIGH - HIST_LOW) / BIN_WIDTH) + 1;
  const loudnessOf = (e) => (e > 0 ? -0.691 + 10 * Math.log10(e) : -Infinity);
  const binFor = (lufs) => Math.min(Math.max(Math.floor((lufs - HIST_LOW) / BIN_WIDTH), 0), BINS - 1);
  const binLoudness = (b) => HIST_LOW + (b + 0.5) * BIN_WIDTH;
  const f32 = Math.fround; // the plugin publishes its readings as float

  function kWeighting(fs) {
    const k1 = Math.tan((Math.PI * 1681.974450955533) / fs), q1 = 0.7071752369554196;
    const vh = Math.pow(10, 3.999843853973347 / 20), vb = Math.pow(vh, 0.4996667741545416);
    const a01 = 1 + k1 / q1 + k1 * k1;
    const shelf = [(vh + (vb * k1) / q1 + k1 * k1) / a01, (2 * (k1 * k1 - vh)) / a01, (vh - (vb * k1) / q1 + k1 * k1) / a01,
      (2 * (k1 * k1 - 1)) / a01, (1 - k1 / q1 + k1 * k1) / a01];
    const k2 = Math.tan((Math.PI * 38.13547087602444) / fs), q2 = 0.5003270373238773;
    const a02 = 1 + k2 / q2 + k2 * k2;
    const highPass = [1, -2, 1, (2 * (k2 * k2 - 1)) / a02, (1 - k2 / q2 + k2 * k2) / a02];
    return { shelf, highPass };
  }

  function gatedMean(energy, count, firstBin) {
    let e = 0, n = 0;
    for (let b = Math.max(0, firstBin); b < BINS; b++) { e += energy[b]; n += count[b]; }
    return n > 0 ? e / n : 0;
  }
  const gateBin = (gate) => binFor(gate) + (binLoudness(binFor(gate)) < gate ? 1 : 0);

  function integratedFrom(hist) {
    if (hist.total === 0) return null;
    const relativeGate = loudnessOf(gatedMean(hist.energy, hist.count, 0)) - 10;
    const gated = gatedMean(hist.energy, hist.count, gateBin(relativeGate));
    return gated > 0 ? f32(loudnessOf(gated)) : null;
  }

  function lraFrom(hist) {
    if (hist.total === 0) return null;
    const relativeGate = loudnessOf(gatedMean(hist.energy, hist.count, 0)) - 20;
    const first = Math.max(0, gateBin(relativeGate));
    let n = 0;
    for (let b = first; b < BINS; b++) n += hist.count[b];
    if (n === 0) return null;
    const rankLow = Math.min(n - 1, Math.floor(0.1 * n)), rankHigh = Math.min(n - 1, Math.floor(0.95 * n));
    let low = 0, high = 0, seen = 0, haveLow = false;
    for (let b = first; b < BINS; b++) {
      if (hist.count[b] === 0) continue;
      seen += hist.count[b];
      if (!haveLow && seen > rankLow) { low = binLoudness(b); haveLow = true; }
      if (seen > rankHigh) { high = binLoudness(b); break; }
    }
    return f32(high - low);
  }

  // ---------------------------------------------------------------------------------------------
  // True peak (TruePeak.h)

  function besselI0(x) {
    let sum = 1, term = 1;
    for (let k = 1; k < 50; k++) {
      term *= (x / (2 * k)) * (x / (2 * k));
      sum += term;
      if (term < 1e-17 * sum) break;
    }
    return sum;
  }

  function truePeakFilters(sampleRate) {
    const oversampling = sampleRate < 60000 ? 4 : 2;
    const taps = oversampling === 4 ? 32 : 24, beta = oversampling === 4 ? 4.5 : 3.5, half = taps / 2;
    const phases = [];
    for (let p = 1; p < oversampling; p++) {
      const f = p / oversampling, h = new Float64Array(taps);
      let sum = 0;
      for (let k = 0; k < taps; k++) {
        const t = f - (k - (half - 1));
        const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
        const r = t / half;
        h[k] = sinc * (besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / besselI0(beta));
        sum += h[k];
      }
      for (let k = 0; k < taps; k++) h[k] /= sum;
      phases.push(h);
    }
    return { oversampling, taps, half, phases };
  }

  function parabolicPeak(a, b, d) {
    const mag = Math.abs(b);
    if (mag < Math.abs(a) || mag < Math.abs(d)) return mag;
    const curvature = a - 2 * b + d;
    if (Math.abs(curvature) < 1e-300) return mag;
    return Math.max(mag, Math.abs(b - ((a - d) * (a - d)) / (8 * curvature)));
  }

  // ---------------------------------------------------------------------------------------------

  const COLUMN_MS = 20;
  const CORR_SECONDS = 0.3;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  /**
   * Measure interleaved audio. Resolves to:
   *   { sampleRate, channels, frames, seconds,
   *     integrated, lra, momentaryMax, shortTermMax  (LUFS / LU; null when there is too little audio)
 *     shortTermMaxAt                               (seconds: where the loudest 3 s ends)
   *     truePeak, samplePeak                          (linear, all channels)
   *     peak[ch], rms[ch]                             (linear, per channel, whole file)
   *     correlation, correlationMin                   (whole file; lowest 300 ms reading; null for mono or silence)
   *     columns: [[peak, rms, truePeak], ...]         (one per 20 ms, linear) }
   * Yields to the page every `chunkFrames`, calling onProgress(0..1). Only the first two channels
   * are measured (LUNA's Main is stereo).
   */
  async function measure(audio, { onProgress, chunkFrames = 1 << 16, signal } = {}) {
    const { sampleRate, frames } = audio;
    let { samples } = audio;
    // NaN and Inf are measured as silence (as the plugin does): clean a copy if there are any
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(samples[i])) { samples = samples.map((x) => (Number.isFinite(x) ? x : 0)); break; }
    }
    const stride = audio.channels;
    const nch = Math.min(2, stride);
    const at = (ch, i) => (i >= 0 && i < frames ? samples[i * stride + ch] || 0 : 0); // NaN/Inf-free below

    // Loudness state
    const { shelf, highPass } = kWeighting(sampleRate);
    const z = Array.from({ length: nch }, () => new Float64Array(4));
    const blockSamples = Math.max(1, Math.round(sampleRate * 0.1));
    let blockEnergy = 0, blockFill = 0, blocksSeen = 0;
    const recent = new Float64Array(30);
    let recentPos = 0;
    const integratedHist = { energy: new Float64Array(BINS), count: new Float64Array(BINS), total: 0 };
    const lraHist = { energy: new Float64Array(BINS), count: new Float64Array(BINS), total: 0 };
    let momentaryMax = NaN, shortTermMax = NaN, shortTermMaxBlock = 0;
    const meanOfLast = (n) => {
      let s = 0;
      for (let k = 1; k <= n; k++) s += recent[(recentPos - k + 30) % 30];
      return s / n;
    };
    const pushBlock = (energy) => {
      recent[recentPos] = energy;
      recentPos = (recentPos + 1) % 30;
      blocksSeen++;
      if (blocksSeen >= 4) {
        const e = meanOfLast(4), m = loudnessOf(e);
        const mf = f32(m);
        if (Number.isFinite(mf) && !(momentaryMax >= mf)) momentaryMax = mf;
        if (m > ABSOLUTE_GATE) { const b = binFor(m); integratedHist.energy[b] += e; integratedHist.count[b]++; integratedHist.total++; }
      }
      if (blocksSeen >= 30) {
        const e = meanOfLast(30), s = loudnessOf(e);
        const sf = f32(s);
        if (Number.isFinite(sf) && !(shortTermMax >= sf)) { shortTermMax = sf; shortTermMaxBlock = blocksSeen; }
        if (s > ABSOLUTE_GATE) { const b = binFor(s); lraHist.energy[b] += e; lraHist.count[b]++; lraHist.total++; }
      }
    };

    // True peak state
    const tp = truePeakFilters(sampleRate);
    const L = tp.oversampling, half = tp.half, taps = tp.taps;
    const lastGrid = new Float64Array(nch);
    const v = new Float64Array(5);
    let truePeak = 0;

    // Levels, correlation, columns
    const peak = new Float64Array(2), sumSq = new Float64Array(2);
    let sumLR = 0;
    const corrA = 1 - Math.exp(-1 / (CORR_SECONDS * sampleRate));
    let cLR = 0, cLL = 0, cRR = 0, correlationMin = null;
    const samplesPerColumn = Math.max(1, Math.round((sampleRate * COLUMN_MS) / 1000));
    const columns = [];
    let colPeak = 0, colTp = 0, colSquares = 0, colFill = 0;

    // Gap (c, c+1) for one channel: largest of the in-between estimates and the refined maxima.
    const gapPeak = (ch, c) => {
      v[0] = at(ch, c);
      v[L] = at(ch, c + 1);
      let g = 0;
      const base = c - (half - 1);
      const fast = base >= 0 && base + taps <= frames;
      for (let p = 1; p < L; p++) {
        const h = tp.phases[p - 1];
        let y = 0;
        if (fast) {
          for (let k = 0, idx = base * stride + ch; k < taps; k++, idx += stride) y += h[k] * samples[idx];
        } else {
          for (let k = 0; k < taps; k++) y += h[k] * at(ch, base + k);
        }
        v[p] = y;
        if (Math.abs(y) > g) g = Math.abs(y);
      }
      for (let i = 0; i < L; i++) {
        const a = i === 0 ? lastGrid[ch] : v[i - 1];
        const r = parabolicPeak(a, v[i], v[i + 1]);
        if (r > g) g = r;
      }
      lastGrid[ch] = v[L - 1];
      return g;
    };

    // Gaps before the first sample (the plugin's detector starts from silence and so meets the
    // first samples' ringing on its way in): fold them into sample 0's column.
    let pendingGap = 0;
    for (let c = -half; c < 0; c++) for (let ch = 0; ch < nch; ch++) pendingGap = Math.max(pendingGap, gapPeak(ch, c));

    for (let start = 0; start < frames; start += chunkFrames) {
      if (signal?.aborted) throw Object.assign(new Error('measurement stopped'), { name: 'AbortError' });
      const end = Math.min(frames, start + chunkFrames);
      for (let i = start; i < end; i++) {
        let framePeak = 0, frameSquares = 0, gaps = 0;
        let l = 0, r = 0;
        for (let ch = 0; ch < nch; ch++) {
          let x = samples[i * stride + ch];
          if (!Number.isFinite(x)) x = 0;
          // K-weighting (transposed direct form II, two stages)
          const s = z[ch];
          const y1 = shelf[0] * x + s[0];
          s[0] = shelf[1] * x - shelf[3] * y1 + s[1];
          s[1] = shelf[2] * x - shelf[4] * y1;
          const y2 = highPass[0] * y1 + s[2];
          s[2] = highPass[1] * y1 - highPass[3] * y2 + s[3];
          s[3] = highPass[2] * y1 - highPass[4] * y2;
          blockEnergy += y2 * y2;

          const mag = Math.abs(x);
          if (mag > framePeak) framePeak = mag;
          if (mag > peak[ch]) peak[ch] = mag;
          sumSq[ch] += x * x;
          frameSquares += x * x;
          if (ch === 0) l = x; else r = x;
          const g = gapPeak(ch, i);
          if (g > gaps) gaps = g;
        }
        if (++blockFill === blockSamples) { pushBlock(blockEnergy / blockSamples); blockEnergy = 0; blockFill = 0; }

        if (nch === 2) {
          sumLR += l * r;
          cLR += (l * r - cLR) * corrA;
          cLL += (l * l - cLL) * corrA;
          cRR += (r * r - cRR) * corrA;
          const d = Math.sqrt(cLL * cRR);
          if (cLL > 1e-6 && cRR > 1e-6 && d > 0) {
            const c = Math.min(1, Math.max(-1, cLR / d));
            if (correlationMin === null || c < correlationMin) correlationMin = c;
          }
        }

        // Sample i's true peak: itself, and the gaps either side
        const t = Math.max(framePeak, pendingGap, gaps);
        pendingGap = gaps;
        if (t > truePeak) truePeak = t;
        if (framePeak > colPeak) colPeak = framePeak;
        if (t > colTp) colTp = t;
        colSquares += frameSquares / nch;
        if (++colFill >= samplesPerColumn) {
          columns.push([colPeak, Math.sqrt(colSquares / colFill), colTp]);
          colPeak = colTp = colSquares = 0;
          colFill = 0;
        }
      }
      onProgress?.(end / frames);
      if (end < frames) await tick();
    }
    if (colFill > 0) columns.push([colPeak, Math.sqrt(colSquares / colFill), colTp]);

    const samplePeak = Math.max(peak[0], nch > 1 ? peak[1] : 0);
    const rms = [Math.sqrt(sumSq[0] / Math.max(1, frames)), Math.sqrt(sumSq[nch > 1 ? 1 : 0] / Math.max(1, frames))];
    const corrDen = Math.sqrt(sumSq[0] * sumSq[1]);
    return {
      sampleRate,
      channels: nch,
      frames,
      seconds: frames / sampleRate,
      integrated: integratedFrom(integratedHist),
      lra: lraFrom(lraHist),
      momentaryMax: Number.isNaN(momentaryMax) ? null : momentaryMax,
      shortTermMax: Number.isNaN(shortTermMax) ? null : shortTermMax,
      // where the loudest 3 s ended, in seconds from the start
      shortTermMaxAt: Number.isNaN(shortTermMax) ? null : (shortTermMaxBlock * blockSamples) / sampleRate,
      truePeak,
      samplePeak,
      peak: nch > 1 ? [peak[0], peak[1]] : [peak[0], peak[0]],
      rms,
      correlation: nch < 2 ? 1 : corrDen > 0 && rms[0] > 1e-3 && rms[1] > 1e-3 ? Math.min(1, Math.max(-1, sumLR / corrDen)) : null,
      correlationMin: nch < 2 ? 1 : correlationMin,
      columns,
      oversampling: L,
    };
  }

  /** Fit `columns` to exactly `n` screen columns: highest peak and true peak, RMS by energy (stretched when there are fewer). */
  function fitColumns(columns, n) {
    if (columns.length === 0 || columns.length === n) return columns;
    if (columns.length < n) return Array.from({ length: n }, (_, k) => columns[Math.floor((k * columns.length) / n)]); // stretched
    const out = [];
    for (let k = 0; k < n; k++) {
      const a = Math.floor((k * columns.length) / n), b = Math.max(a + 1, Math.floor(((k + 1) * columns.length) / n));
      let p = 0, e = 0, t = 0;
      for (let i = a; i < b; i++) { p = Math.max(p, columns[i][0]); e += columns[i][1] ** 2; t = Math.max(t, columns[i][2]); }
      out.push([p, Math.sqrt(e / (b - a)), t]);
    }
    return out;
  }

  return { parseWav, measure, fitColumns, truePeakFilters, kWeighting };
})();

globalThis.AnalyserMeasure = AnalyserMeasure;
