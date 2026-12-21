# KeyFlow — Electone & Piano Tutor

A key-signature-aware sheet music transcriber and interactive falling-notes tutor supporting both **3-tier Yamaha Electone** (`UK` / `LK` / `PK`) and **2-hand Grand Piano** (`RH` / `LH`) modes.

**Live site:** https://gutentag-cloud.github.io/keyflow-piano/

## Features
- **Key-signature-aware `ABCDEFG` transcription** — preserves key signatures, double-sharps/naturals, and measure accidentals across every bar.
- **VexFlow 5.12 (Bravura) sheet music** — engraved Grand Staff & Electone 3-staff score with live playhead, auto-scroll, double barlines, and authentic vector `§ Segno` / `To Coda ⊕` / `D.S. al Coda` / `⊕ Coda` form markings.
- **Falling-notes waterfall & fingering guide** — variable speed (`0.25×`–`2.00×`), `Watch` / `Wait` / `Play Along` modes, bar looping, metronome, Web MIDI input, and ergonomic `1–5` (`T`/`H` pedal) fingering badges.
- **Concert Grand audio** — locally bundled Salamander Grand Piano V3 (Yamaha C5) stereo MP3 samples with early-reflection reverb, plus `Grand + Strings`, `Drawbar Organ`, and `Strings` voices.
- **Built-in repertoire (15 pieces)** — includes *Pulse — Tony Ann (Full)* (with real `D.S. al Coda` playback: Bars `1–47 → 18–24 → 48–51`), *Pulse Easy Study*, *Summer Study*, *Minuet in G*, *Canon in D*, *Ode to Joy*, *Moonlight Sonata*, *Für Elise*, plus **7 classical pieces transcribed from open-source Mutopia Project PDFs**: *Bach — Prelude in C Major (BWV 846)*, *Satie — Gymnopédie No. 1*, *Bach — Invention No. 1 (BWV 772)*, *Mozart — Rondo Alla Turca (Theme, K. 331)*, *Joplin — The Entertainer (Intro & A)*, *Chopin — Nocturne Op. 9 No. 2 (Opening)*, and *Debussy — Clair de Lune (Opening)*.
- **Import & Export** — supports **PDF / JPG / PNG** sheet music (local `homr` neural OMR or in-browser `pdfjs-dist`), **MusicXML**, **MIDI**, and **ABC / Letters**, plus key transposition and Standard MIDI export (with `D.S. al Coda` unfolding).

## Local Development (with PDF → MIDI Neural OMR)
The hosted GitHub Pages build runs all client-side features statically. To enable local **PDF → MIDI neural OMR** via `homr`:

```bash
npm install
npm start
# Open http://127.0.0.1:3456
```

To enable neural PDF transcription locally, install `homr[cpu]==1.0.0` in a `.venv` Python environment inside the repo (`server/server.mjs` automatically prefers `.venv/bin/python`, falling back to `server/pdf_omr.py`).

## Credits
- **Salamander Grand Piano V3 (Yamaha C5)** stereo samples by Alexander Holm — licensed under [CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/) (see [`public/audio/salamander/LICENSE.txt`](public/audio/salamander/LICENSE.txt)).
- **VexFlow 5.12** Bravura engraving library (bundled in `public/vendor/vexflow-bravura.js`).
- **Open-Source Sheet Music Scores ([Mutopia Project](https://www.mutopiaproject.org/))**:
  - Public Domain: *J.S. Bach — Prelude in C Major, BWV 846* (typeset by Tobias Erbsland), *Erik Satie — Gymnopédie No. 1* (Dover Edition, Evin Robertson), *W.A. Mozart — Rondo Alla Turca, K. 331*, *Scott Joplin — The Entertainer* (1902 edition, Chris Sawer), *Claude Debussy — Clair de Lune* (E. Fromont 1905, Keith OHara).
  - [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/): *J.S. Bach — Invention No. 1, BWV 772* (Bach-Gesellschaft, typeset by jeff covey) and *Frédéric Chopin — Nocturne Op. 9 No. 2* (G. Schirmer 1881, typeset by Renato Biolcati Rinaldi).
