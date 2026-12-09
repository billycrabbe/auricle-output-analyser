# Output Analyser (LUNA Add On)

![Output Analyser](screenshot.png)

Free auricle audio Add On for UA LUNA. It measures LUNA's Main output with no plugin on the
session: a live L/R meter, a full loudness measurement of the mix on demand, and an A/B of
what you hear now against what you measured.

## What it shows

- **Live (while LUNA plays):** L/R peak bars with peak hold, max and LUNA's clip light, from
  LUNA's own Main meter (`session.master.meter`, about 30 updates a second, post-fader,
  peak-reading). "PEAK AVG" is a 3 s power average of that meter (peak-based, not LUFS).
- **Measure Main:** bounces Main offline (`session.bounceMain`) over the selection, or else the
  whole session, and measures the file in the page: integrated LUFS, LRA, momentary and
  short-term max, 4x oversampled true peak, sample peak, PLR, L/R peak and RMS, correlation
  and the waveform. The numbers sit under "LAST MEASURED" and dim while playing, because they
  are a snapshot.
- **A/B:** while LUNA plays, the live peak is drawn over the measured waveform at the
  playhead's spot, with the playhead. "NOW VS MEASURED HERE" is the live peak against the
  measured peak at that spot. With nothing measured, the screen scrolls the live peak.
- **Reference:** "Set as reference" keeps a measurement in the session (session storage).
  Later measurements of the same range show the change beside each number, the reference's
  outline over the waveform and its correlation marker. A different range or length is
  flagged and not compared.

LUNA gives an Add On only the Main peak meter, so live LUFS, true peak and correlation are
not available: those come from Measure Main. The bounce goes to
`/tmp/Output Analyser - Main.wav`, which is overwritten each time.

## Files

- `measure.js`: WAV reading and the measurements (BS.1770 loudness, LRA, true peak). No DOM, no LUNA.
- `logic.js`: meter scale, peak hold, reference store and comparison, live trail.
- `screen.js`: the waveform screen.
- `main.js`, `index.html`: the panel.
- `tests/`: `npm test` (`Luna.MockEngine` and EBU test signals). `tests/demo.html` (made by
  `node tests/make-demo.mjs`) runs the panel on the mock engine in a browser; add `?measure`,
  `?compare` or `?play`.

## Develop

```sh
npm install
npm test
npx ua-builder install   # symlinks into LUNA's Add Ons folder: Add Ons > Browsers
```

UA Universe's card shows `icon.png` (the manifest's `icon`); `screenshot.png` is the listing
picture. Both are made by `design/make_art.py` with the auricle brand kit in the
auricle-release repo; `design/panel.png` is the panel itself.
