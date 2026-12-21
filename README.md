# KeyFlow — Electone & Piano Tutor

A key-signature-aware sheet music transcriber and interactive falling-notes tutor supporting both **3-tier Yamaha Electone** (`UK` / `LK` / `PK`) and **2-hand Grand Piano** (`RH` / `LH`) modes.

**Live site:** https://gutentag-cloud.github.io/keyflow-piano/

## Features
- **Key-signature-aware `ABCDEFG` transcription** — preserves key signatures, double-sharps/naturals, and measure accidentals across every bar.
- **VexFlow 5.12 (Bravura) sheet music** — engraved Grand Staff & Electone 3-staff score with live playhead, auto-scroll, double barlines, and authentic vector `§ Segno` / `To Coda ⊕` / `D.S. al Coda` / `⊕ Coda` form markings.
- **Falling-notes waterfall & fingering guide** — variable speed (`0.25×`–`2.00×`), `Watch` / `Wait` / `Play Along` modes, bar looping, metronome, Web MIDI input, and ergonomic `1–5` (`T`/`H` pedal) fingering badges.
- **Concert Grand audio** — locally bundled Salamander Grand Piano V3 (Yamaha C5) stereo MP3 samples with early-reflection reverb, plus `Grand + Strings`, `Drawbar Organ`, and `Strings` voices.
- **Built-in repertoire (442 pieces)** — **8 eager featured pieces** (*Pulse — Tony Ann (Full)* with real `D.S. al Coda` playback, *Pulse Easy Study*, *Summer Study*, *Minuet in G*, *Canon in D*, *Ode to Joy*, *Moonlight Sonata*, *Für Elise*) plus a **lazy-loaded library of 434 open-source Mutopia Project scores** (`public/data/library/*.json`, loaded on demand in `<30ms` with instant `⌘K` / `⋯ → Search Library…` search): **Baroque (140)**, **Classical (138)**, **Romantic (116)**, **Impressionist & Modern (21)**, and **Ragtime (19)**.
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
  - **434 piano scores** across **60 composers** indexed in `public/js/libraryCatalog.js` and stored under `public/data/library/` (Public Domain & Creative Commons [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) / [CC BY-SA 2.5–4.0](https://creativecommons.org/licenses/by-sa/4.0/)), including *J.S. Bach, C.P.E. Bach, Scarlatti, Handel, Mozart, Beethoven, Chopin, Schumann, Brahms, Schubert, Liszt, Tchaikovsky, Grieg, Bizet, Burgmüller, Alkan, Albéniz, Bartók, Debussy, Satie, Joplin,* and more. Each piece's license notice appears in the score header strip; individual typesetter credits appear on each piece's Mutopia Project page.
