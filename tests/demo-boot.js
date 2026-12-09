// tests/demo.html: the real panel against a mock LUNA session (Luna.MockEngine, in the page).
// The Main meter moves with a made-up signal, and Measure Main "bounces" tests/demo.wav (put any
// 32-bit float or PCM WAV there; it is not committed). Not packed into the .lunaaddon.
globalThis.ANALYSER_CONNECT = async () => {
  const engine = new Luna.MockEngine();
  engine.addSession('demo', { name: 'Demo', tracks: ['Drums', 'Bass', 'Vocal'] });
  engine.addNode('/gui/add_ons/com.auricleaudio.outputanalyser');
  await engine.settled();
  const luna = await Luna.connect({ port_: engine.port() });
  const session = await luna.session();
  await session.ready();
  engine.mediaFiles[OutputLogic.bouncePath(luna)] = true;
  OutputLogic.readBytes = async () => (await fetch('demo.wav')).arrayBuffer();

  // The Main meter: a beat at about -9 dBFS peak, like LUNA's level pushes (30 a second)
  const meterPath = session.master.meter.path;
  let t = 0;
  setInterval(() => {
    t += 1 / 30;
    const beat = Math.exp(-((t % 0.5) / 0.12));
    const db = -9 - 14 * (1 - beat) + (Math.random() - 0.5);
    engine.setValue(meterPath, 'level', [OutputLogic.dbToMeter(db), OutputLogic.dbToMeter(db - 0.8)]);
  }, 33);

  // demo.html?play: the transport plays from 0:30 (location pushes), so the live peak draws over
  // the measured waveform. The fake meter runs 2 dB hot in the second half, as if the mix changed.
  if (new URLSearchParams(location.search).has('play')) {
    await session.musical.ready();
    const tl = session.musical.timeline;
    const tp = session.transport.path;
    let secs = 30;
    engine.setValue(tp, 'playing', true);
    setInterval(() => {
      secs += 1 / 30 * 8; // 8x, so the demo covers ground
      engine.setValue(tp, 'location', { tick: Math.round(tl.tickAtSeconds(secs % 240)) });
    }, 33);
  }

  // Finish each bounce like an offline render: progress, then done
  setInterval(() => {
    for (const uid of engine.children('/renders')) {
      const p = Number(engine.value(`/renders/${uid}`, 'percent_complete') ?? 0);
      engine.finishRender(uid, p >= 100 ? { state: 'completed' } : { percent: Math.min(100, p + 20) });
    }
  }, 120);
  return luna;
};

// demo.html?measure presses Measure Main once the panel is up (for headless screenshots).
// demo.html?compare measures, sets that as the reference, then measures a "remix" with the
// second half 1.5 dB louder, to show the deltas and the reference outline.
const demoArgs = new URLSearchParams(location.search);
let demoGain = 1;
const parse = AnalyserMeasure.parseWav;
AnalyserMeasure.parseWav = (bytes) => {
  const a = parse(bytes);
  if (demoGain !== 1) for (let i = a.samples.length >> 1; i < a.samples.length; i++) a.samples[i] *= demoGain;
  return a;
};
const click = (id) => document.getElementById(id).click();
const until = async (test) => { while (!test()) await new Promise((r) => setTimeout(r, 50)); };
const measuredOnce = () => /measured in/.test(document.getElementById('status').textContent);
if (demoArgs.has('measure') || demoArgs.has('compare')) {
  addEventListener('load', () => setTimeout(async () => {
    click('measure');
    if (!demoArgs.has('compare')) return;
    await until(measuredOnce);
    click('setRef');
    await until(() => !document.getElementById('clearRef').hidden);
    demoGain = Math.pow(10, 1.5 / 20);
    await new Promise((r) => setTimeout(r, 1100)); // a new minute-stamp is not needed, a new `when` is
    document.getElementById('status').textContent = '';
    click('measure');
  }, 600));
}
