// Output Analyser: the side panel (or window). No plugin.
//
//   Live      LUNA's Main meter (session.master.meter): level per side, our 1.5 s hold, the
//             highest level since it was clicked, LUNA's clip light. dB from OutputLogic.METER_TAPER.
//             Also a peak-based 3 s average (labelled as such: LUNA's meter is peak, not LUFS)
//             and MAX against the reference's sample peak.
//   Measured  "Measure Main" bounces Main offline (the selection, else the whole session), reads
//             the WAV LUNA serves back, and measures it in measure.js. The last result per
//             session is kept in this page's storage, so it shows again when the panel reopens.
//   Reference "Set as reference" keeps a measurement in the session (session storage). Later
//             measurements of the same range show the change beside each number and the
//             reference's outline over the waveform.
//
// Drawing follows the SDK's DRAWING.md: meter bars move by transform, DOM text is written only
// when it changes, the canvas redraws at most once a frame.

const $ = (id) => document.getElementById(id);
const L = globalThis.OutputLogic;
const S = globalThis.AnalyserScreen;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MINUS = '−', DASH = '–';

let luna;
let session;
let sessionOffs = [];
let measured = null; // { result, range, realTime, bounceSeconds, when }
let reference = null; // the same shape, kept in the session
let running = null; // AbortController while measuring
let meter = L.newMeterState();
let trail = L.newTrail();     // the live peak over the measured waveform (A/B)
let history = L.newHistory(); // the live peak, scrolling, while nothing is measured
let pass = 0;                 // bumped at each play start: a column heard again starts over

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const say = (text, isError = false) => { setText($('status'), text); $('status').classList.toggle('err', isError); };

function signed(v, decimals = 1) {
  const r = Math.round(v * 10 ** decimals) / 10 ** decimals;
  const m = Math.abs(r).toFixed(decimals);
  return r > 0 ? `+${m}` : r < 0 ? MINUS + m : m;
}
const fmt = (v, suffix = '') => (v === null || v === undefined || !Number.isFinite(v) ? DASH : signed(v) + suffix);
const minSec = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function message(...nodes) {
  const box = $('message');
  box.hidden = nodes.length === 0;
  box.replaceChildren(...nodes);
}
const textNode = (t) => Object.assign(document.createElement('div'), { textContent: t });

// ---------------------------------------------------------------------------------------------
// Session

async function bindSession() {
  for (const off of sessionOffs) off();
  sessionOffs = [];
  session = luna.sessions.current();
  meter = L.newMeterState();
  paintMeter();
  if (!session) {
    measured = null;
    reference = null;
    showMeasured();
    $('measure').disabled = true;
    return say('no session open');
  }
  await session.ready();
  const master = session.master;
  if (master) {
    sessionOffs.push(master.meter.onChange(() => {
      const now = performance.now();
      L.pushMeter(meter, master.meter.level.value ?? [], master.meter.clip.value ?? [], now);
      const db = L.meterToDb(Math.max(meter.level[0], meter.level[1]));
      const linear = Number.isFinite(db) ? Math.pow(10, db / 20) : 0;
      if (measured) {
        const col = playingNow() ? L.columnAt(measured, playheadSeconds()) : -1;
        if (col >= 0) { L.trailPush(trail, col, linear, pass); trail.current = col; }
      } else {
        L.historyPush(history, linear, now);
      }
      requestMeterPaint();
      requestDraw();
    }));
  }
  sessionOffs.push(session.context.selectionStart.onChange(paintButton), session.context.selectionStop.onChange(paintButton));
  const playing = session.transport?.playing;
  if (playing) sessionOffs.push(playing.onChange(paintPlaying));
  paintPlaying();
  session.musical?.ready?.().catch(() => {});
  measured = loadKept(session.uid);
  trail = L.newTrail();
  history = L.newHistory();
  const forSession = session;
  try { reference = await L.loadReference(forSession); } catch { reference = null; }
  if (session !== forSession) return;
  showMeasured();
  paintButton();
  say(session.name.value ?? '');
}

const playingNow = () => session?.transport?.playing?.value === true;
// The playhead in timeline seconds; -1 until LUNA's tempo map is known
function playheadSeconds() {
  const tick = session?.transport?.location?.value?.tick;
  try { return typeof tick === 'number' ? session.musical.timeline.seconds(tick) : -1; } catch { return -1; }
}

// While LUNA plays, the measured numbers are a snapshot of the mix as it was: dim them. The
// screen stays bright: the live peak is drawn over the measured waveform there.
function paintPlaying() {
  const on = playingNow();
  if (on) pass++;
  document.body.classList.toggle('playing', on);
  paintLiveHint();
}
function paintLiveHint() {
  setText($('liveHint'), !measured ? 'LIVE · LAST 26 s' : playingNow() ? 'LIVE OVER MEASURED' : 'PLAY TO SEE LIVE OVER IT');
}

function paintButton() {
  if (running) return;
  const sel = session && L.selection(session);
  $('measure').disabled = !session;
  setText($('measure'), sel ? 'Measure Main · selection' : 'Measure Main');
}

// Kept results, per session
const keptKey = (uid) => `measured:${uid}`;
function loadKept(uid) {
  try { return JSON.parse(localStorage.getItem(keptKey(uid)) ?? 'null'); } catch { return null; }
}
function keep(uid, m) {
  try { localStorage.setItem(keptKey(uid), JSON.stringify(m)); } catch { /* full: the result still shows */ }
}

// ---------------------------------------------------------------------------------------------
// Measure Main

$('measure').onclick = async () => {
  if (running || !session) return;
  const forSession = session;
  const started = performance.now();
  running = new AbortController();
  $('measure').disabled = true;
  $('setRef').disabled = true;
  $('stop').hidden = false;
  $('progress').hidden = false;
  const stageText = { bounce: 'BOUNCING MAIN', read: 'READING THE BOUNCE', measure: 'MEASURING' };
  try {
    const m = await L.measureMain(luna, forSession, {
      signal: running.signal,
      onStage: (stage, p, extra) => {
        let text = stageText[stage];
        if (stage === 'bounce' && extra?.realTime) text += ' IN REAL TIME' + (extra.secondsLeft ? ` · ${minSec(extra.secondsLeft)} LEFT` : '');
        setText($('progressText'), `${text} ${Math.round((p ?? 0) * 100)}%`);
        $('progressFill').style.width = `${((p ?? 0) * 100).toFixed(1)}%`;
      },
    });
    const kept = L.summary(m);
    // Where the measured range starts on the timeline, to line the live peak up with it
    try { kept.startSeconds = m.range ? forSession.musical.timeline.seconds(m.range.startTick) : 0; } catch { kept.startSeconds = 0; }
    keep(forSession.uid, kept);
    if (session === forSession) { measured = kept; trail = L.newTrail(); showMeasured(); }
    say(`measured in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  } catch (e) {
    say(e?.name === 'AbortError' || /abort/i.test(e?.message ?? '') ? 'stopped' : `could not measure: ${e?.message ?? e}`, e?.name !== 'AbortError');
  } finally {
    running = null;
    $('stop').hidden = true;
    $('progress').hidden = true;
    paintButton();
    paintRef();
  }
};
$('stop').onclick = () => running?.abort();

$('setRef').onclick = async () => {
  if (!session || !measured) return;
  const forSession = session, kept = measured;
  $('setRef').disabled = true;
  try {
    await L.saveReference(forSession, kept);
    if (session === forSession) { reference = kept; showMeasured(); say('reference set'); }
  } catch (e) {
    say(`could not keep the reference: ${e?.message ?? e}`, true);
  } finally { paintRef(); }
};
$('clearRef').onclick = async () => {
  if (!session) return;
  const forSession = session;
  try {
    await L.clearReference(forSession);
    if (session === forSession) { reference = null; showMeasured(); say('reference cleared'); }
  } catch (e) { say(`could not clear the reference: ${e?.message ?? e}`, true); }
};

const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const rangeName = (m) => (m.range ? 'SELECTION' : 'WHOLE SESSION');

function paintRef() {
  const r = reference;
  $('refText').classList.toggle('set', !!r);
  setText($('refText'), r ? `REF ${clock(r.when)} · ${r.range ? 'SEL' : 'ALL'} ${minSec(r.result.seconds)} · ${fmt(r.result.integrated ?? null)} LUFS` : 'NO REFERENCE');
  $('refText').title = r ? `Reference: measured ${new Date(r.when).toLocaleString()}, ${rangeName(r).toLowerCase()}, ${minSec(r.result.seconds)}` : 'A measurement kept in this session to compare later ones with';
  $('clearRef').hidden = !r;
  $('setRef').disabled = !measured || running !== null || (r && r.when === measured.when);
  setText($('setRef'), r ? 'Replace' : 'Set as reference');
  const cmp = L.comparable(measured, r);
  $('refWarn').hidden = !(measured && r && !cmp.ok);
  if (measured && r && !cmp.ok) setText($('refWarn'), `NOT COMPARED: ${cmp.why} Measure the same range to compare.`.toUpperCase());
}
// A reference is compared with when it is not the measurement itself and covers the same range
const compared = () => (measured && reference && reference.when !== measured.when && L.comparable(measured, reference).ok ? reference : null);

function showMeasured() {
  paintRef();
  if (!measured) {
    clearReadings();
    $('scope').textContent = 'NOT MEASURED YET';
    setText($('measuredTitle'), 'NOT MEASURED YET');
    paintLiveHint();
    return session ? message() : message(textNode('Open a session in LUNA.'));
  }
  paintLiveHint();
  message();
  const m = measured;
  const r = m.result;
  const what = m.range ? 'SELECTION' : 'WHOLE SESSION';
  const age = new Date(m.when);
  $('scope').textContent = `${what} · ${minSec(r.seconds)} · ${r.sampleRate / 1000} kHz · ${age.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${m.realTime ? ' · REAL-TIME BOUNCE' : ''}`;
  setText($('measuredTitle'), `LAST MEASURED · ${clock(m.when)} · ${m.range ? `SELECTION ${minSec(r.seconds)}` : 'WHOLE SONG'}`);
  const readings = L.readings(r);
  paint(readings);
  const ref = compared();
  paintDeltas(ref ? L.deltas(readings, L.readings(ref.result)) : null, ref && L.readings(ref.result));
  requestDraw();
}

// ---------------------------------------------------------------------------------------------
// Painting: the measurement

const FLOOR = -48;
const meterPos = (db) => (db === null || !Number.isFinite(db) ? 0 : Math.min(1, Math.max(0, (db - FLOOR) / -FLOOR)));

function buildStatic() {
  $('scale').replaceChildren(...[-48, -36, -24, -18, -12, -6, 0].map((db) =>
    Object.assign(document.createElement('span'), { textContent: db === 0 ? '0' : MINUS + -db, style: `left:${meterPos(db) * 100}%` })));
  for (const side of ['L', 'R']) $(`bar${side}`).querySelector('.limit').style.left = `${meterPos(-1) * 100}%`;
  $('liveScale').replaceChildren(...[-40, -30, -18, -12, -6, 0].map((db) =>
    Object.assign(document.createElement('span'), { textContent: db === 0 ? '0' : MINUS + -db, style: `left:${L.dbToMeter(db) * 100}%` })));
  for (const side of ['L', 'R']) $(`live${side}`).querySelector('.limit').style.left = `${L.dbToMeter(-1) * 100}%`;
}

function clearReadings() {
  for (const id of ['integrated', 'shortTermMax', 'momentaryMax', 'lra', 'length', 'loudestAt', 'truePeak', 'samplePeak', 'plr', 'rmsL', 'rmsR', 'tpValue']) setText($(id), DASH);
  setText($('corrText'), `CORRELATION ${DASH}`);
  $('corrMarker').hidden = true;
  paintDeltas(null);
  for (const side of ['L', 'R']) {
    const bar = $(`bar${side}`);
    bar.querySelector('.peak').style.width = '0';
    bar.querySelector('.rms').style.width = '0';
    bar.querySelector('.hold').hidden = true;
  }
  requestDraw();
}

function paint(r) {
  setText($('integrated'), fmt(r.integrated));
  $('integrated').classList.toggle('glow', r.integrated !== null);
  setText($('shortTermMax'), fmt(r.shortTermMax));
  setText($('momentaryMax'), fmt(r.momentaryMax));
  setText($('lra'), r.lra === null ? DASH : `${r.lra.toFixed(1)} LU`);
  setText($('length'), minSec(r.seconds));
  setText($('loudestAt'), r.shortTermMaxAt === null ? DASH : minSec(Math.max(0, r.shortTermMaxAt - 3)));
  const over = r.truePeakDb !== null && r.truePeakDb > -1;
  setText($('truePeak'), fmt(r.truePeakDb, ' dBTP'));
  $('truePeak').classList.toggle('over', over);
  setText($('samplePeak'), fmt(r.samplePeakDb, ' dB'));
  setText($('plr'), r.plr === null ? DASH : `${r.plr.toFixed(1)} dB`);

  setText($('tpValue'), fmt(r.truePeakDb));
  $('tpPill').classList.toggle('over', over);

  // Whole-range peak (bar) and RMS (lower half) per side
  [['L', 0], ['R', 1]].forEach(([side, ch]) => {
    const bar = $(`bar${side}`);
    const peakEl = bar.querySelector('.peak');
    peakEl.style.setProperty('--w', `${bar.clientWidth}px`);
    peakEl.style.width = `${meterPos(r.peakDb[ch]) * 100}%`;
    bar.querySelector('.rms').style.width = `${meterPos(r.rmsDb[ch]) * 100}%`;
    const hold = bar.querySelector('.hold');
    hold.hidden = !(r.peakDb[ch] > FLOOR);
    hold.style.left = `${meterPos(r.peakDb[ch]) * 100}%`;
    setText($(`rms${side}`), r.rmsDb[ch] === null || r.rmsDb[ch] <= FLOOR ? DASH : signed(r.rmsDb[ch]));
  });

  const corr = r.correlation;
  const c = (v) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(2);
  setText($('corrText'), `CORRELATION ${corr === null ? DASH : c(corr)}${r.correlationMin === null ? '' : ` · LOWEST ${c(r.correlationMin)}`}`);
  $('corrMarker').hidden = corr === null;
  if (corr !== null) $('corrMarker').style.left = `${((corr + 1) / 2) * 100}%`;
}

// "+0.8 vs ref" under each number; for LRA and PLR in dB/LU, for correlation in its own units
function paintDeltas(d, refReadings = null) {
  const keys = ['integrated', 'shortTermMax', 'momentaryMax', 'lra', 'truePeakDb', 'samplePeakDb', 'plr'];
  for (const k of keys) setText($(`d_${k}`), d && d[k] !== null ? `${signed(d[k])} vs ref` : '');
  const corrRef = refReadings?.correlation ?? null;
  $('corrRef').hidden = corrRef === null;
  if (corrRef !== null) $('corrRef').style.left = `${((corrRef + 1) / 2) * 100}%`;
  if (d && d.correlation !== null) {
    const t = $('corrText').textContent.replace(/ · Δ.*$/, '');
    setText($('corrText'), `${t} · Δ ${(d.correlation >= 0 ? '+' : MINUS) + Math.abs(d.correlation).toFixed(2)}`);
  }
}

const requestDraw = L.coalesce(() => {
  const fit = (m) => globalThis.AnalyserMeasure.fitColumns(m.result.columns, L.SCREEN_COLUMNS);
  const ref = compared();
  if (!measured) return S.draw($('wave'), history.cols, null, null);
  const live = { peak: trail.peak, pass: trail.pass, playhead: playingNow() ? L.columnAt(measured, playheadSeconds()) : -1 };
  S.draw($('wave'), fit(measured), ref ? fit(ref) : null, live);
});
new ResizeObserver(requestDraw).observe($('screen'));

// ---------------------------------------------------------------------------------------------
// Painting: the live meter

const requestMeterPaint = L.coalesce(() => paintMeter()); // frames, or a timer when the page gets none
function paintMeter() {
  [['L', 0], ['R', 1]].forEach(([side, ch]) => {
    const bar = $(`live${side}`);
    bar.querySelector('.lvl').style.transform = `scaleX(${Math.min(1, meter.level[ch])})`;
    const hold = bar.querySelector('.hold');
    hold.hidden = !(meter.hold[ch] > 0);
    hold.style.left = `${Math.min(1, meter.hold[ch]) * 100}%`;
  });
  const maxDb = L.meterToDb(meter.max);
  setText($('liveMax'), Number.isFinite(maxDb) ? signed(maxDb) : DASH);
  $('clip').classList.toggle('on', meter.clip);
  const avg = L.peakAverage(meter, performance.now());
  setText($('liveAvg'), Number.isFinite(avg) && avg > -60 ? `${signed(avg)} dB` : DASH);
  // A/B at the playhead: the live peak in this column against the measured peak in it
  let vs = DASH;
  const c = trail.current;
  if (measured && playingNow() && trail.pass[c] === pass && trail.peak[c] > 0) {
    const then = globalThis.AnalyserMeasure.fitColumns(measured.result.columns, L.SCREEN_COLUMNS)[c]?.[0];
    if (then > 0) vs = `${signed(20 * Math.log10(trail.peak[c] / then))} dB`;
  }
  setText($('liveVsHere'), vs);
}
// Falling hold with no pushes (LUNA sends nothing on silence)
setInterval(() => {
  const now = performance.now();
  let changed = false;
  for (let ch = 0; ch < 2; ch++) if (meter.hold[ch] > meter.level[ch] && now - meter.holdAt[ch] > 1500) { meter.hold[ch] = meter.level[ch]; changed = true; }
  if (changed || meter.recent.length) requestMeterPaint(); // the 3 s average falls with no pushes
}, 250);
$('liveMax').onclick = () => { meter.max = 0; paintMeter(); };
$('clip').onclick = () => { meter.clip = false; paintMeter(); };

buildStatic();
clearReadings();

// ---------------------------------------------------------------------------------------------
// Connection

async function connect() {
  const open = globalThis.ANALYSER_CONNECT ?? (() => Luna.connect()); // tests/demo.html swaps in a mock engine
  for (;;) {
    try {
      luna = await open();
      break;
    } catch (e) {
      say(e instanceof Luna.NotRunning ? 'waiting for LUNA...' : e.message);
      await sleep(1500);
    }
  }
  Luna.bindShortcuts(luna);
  await luna.sessions.ready();
  luna.gui.watch?.();
  luna.sessions.focused.onChange(() => void bindSession());
  luna.sessions.items.onChange(() => void bindSession());
  luna.status.onChange(() => { if (luna.status.value === 'disconnected') say('reconnecting...'); });
  await bindSession();
}

connect().catch((e) => say(e?.message ?? String(e), true));
