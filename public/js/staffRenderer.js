/**
 * VexFlow 5.12 (Bravura SMuFL) Concert-Grade Sheet Music Renderer
 * - Renders authentic engraved Grand Staff (Piano: RH + LH, zero Electone pedal notes!)
 *   AND 3-staff Electone Score (UK + LK + PK) with real curly braces, brackets,
 *   beamed 8th/16th notes, stacked chords, rests, dots, ledger lines, and accidentals.
 * - Clean ABCDEFG note letters + crisp fingering numbers (1–5 / T / H) above/below notes.
 * - Pixel-accurate live playhead interpolated directly from rendered VexFlow measure positions.
 * - Zero innerHTML; all DOM elements are created by VexFlow SVG backend or createElementNS.
 */

import { formatNoteLabel, resolveStaffStep, alterToAscii } from './musicTheory.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Map KeyFlow fifths (-7..+7) to VexFlow major/minor key signature strings
const VF_MAJOR_KEYS = {
  '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F',
  '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#',
};
const VF_MINOR_KEYS = {
  '-7': 'Abm', '-6': 'Ebm', '-5': 'Bbm', '-4': 'Fm', '-3': 'Cm', '-2': 'Gm', '-1': 'Dm',
  '0': 'Am', '1': 'Em', '2': 'Bm', '3': 'F#m', '4': 'C#m', '5': 'G#m', '6': 'D#m', '7': 'A#m',
};

// Snap arbitrary beat duration into cleanest VexFlow duration token + optional dot
const DUR_TABLE = [
  { beats: 4.0, dur: 'w', dot: false },
  { beats: 3.0, dur: 'h', dot: true },
  { beats: 2.0, dur: 'h', dot: false },
  { beats: 1.5, dur: 'q', dot: true },
  { beats: 1.0, dur: 'q', dot: false },
  { beats: 0.75, dur: '8', dot: true },
  { beats: 0.5, dur: '8', dot: false },
  { beats: 0.375, dur: '16', dot: true },
  { beats: 0.25, dur: '16', dot: false },
  { beats: 0.125, dur: '32', dot: false },
];

function quantizeDuration(beats) {
  let best = DUR_TABLE[4];
  let bestDiff = Infinity;
  for (const row of DUR_TABLE) {
    const diff = Math.abs(row.beats - beats);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = row;
    }
  }
  return best;
}

function splitBeatsIntoRests(beats) {
  const out = [];
  let rem = Math.round(beats * 4) / 4;
  for (const row of DUR_TABLE) {
    if (row.dot && rem >= row.beats && row.beats >= 1.5) {
      out.push(row);
      rem -= row.beats;
    } else if (!row.dot && rem + 0.001 >= row.beats) {
      while (rem + 0.001 >= row.beats && out.length < 8) {
        out.push(row);
        rem -= row.beats;
      }
    }
  }
  return out;
}

function noteToVexKey(note) {
  const acc = note.alter === 1 ? '#' : note.alter === -1 ? 'b' : note.alter === 2 ? '##' : note.alter === -2 ? 'bb' : '';
  return `${note.letter.toLowerCase()}${acc}/${note.octave}`;
}

export class GrandStaffRenderer {
  constructor(containerEl, callbacks = {}) {
    this.container = containerEl;
    this.onNoteClick = callbacks.onNoteClick || (() => {});
    this.onStaffAddNote = callbacks.onStaffAddNote || (() => {});
    this.onNoteDelete = callbacks.onNoteDelete || (() => {});

    this.score = null;
    this.instrument = 'electone'; // 'electone' | 'piano'
    this.editMode = false;
    this.showNoteLabels = true;
    this.showFingers = true;
    this.notationStyle = 'letter';
    this.showOctaves = true;

    this.svgEl = null;
    this.playheadEl = null;
    this.measureBounds = []; // Array of { m, startBeat, endBeat, x0, x1 }
    this.noteBeatX = [];     // Array of { beat, x }
    this.noteGroups = new Map(); // noteId -> SVGElement
    this.lastActiveIds = new Set();
    this.tierY = { upper: 36, lower: 152, pedal: 256 };
    this.svgHeight = 290;
  }

  setOptions(opts = {}) {
    if (opts.instrument !== undefined) this.instrument = opts.instrument;
    if (opts.editMode !== undefined) this.editMode = opts.editMode;
    if (opts.showNoteLabels !== undefined) this.showNoteLabels = opts.showNoteLabels;
    if (opts.showFingers !== undefined) this.showFingers = opts.showFingers;
    if (opts.notationStyle !== undefined) this.notationStyle = opts.notationStyle;
    if (opts.showOctaves !== undefined) this.showOctaves = opts.showOctaves;
    if (this.score) this.render(this.score);
  }

  render(score) {
    this.score = score;
    this.noteGroups.clear();
    this.lastActiveIds.clear();
    this.measureBounds = [];
    this.noteBeatX = [];

    const VF = window.VexFlow;
    if (!VF) {
      const fallback = document.createElement('div');
      fallback.style.padding = '16px';
      fallback.style.color = '#334155';
      fallback.textContent = 'Sheet music engine loading…';
      this.container.replaceChildren(fallback);
      return;
    }

    const isElectone = this.instrument === 'electone';
    const keyStr = score.mode === 'minor'
      ? (VF_MINOR_KEYS[String(score.keyFifths)] || 'Am')
      : (VF_MAJOR_KEYS[String(score.keyFifths)] || 'C');
    const timeStr = `${score.beatsPerMeasure}/${score.beatType}`;

    // Scale gently larger so notes & Bravura glyphs look big, lush, and easy to read!
    const scale = isElectone ? 0.84 : 0.98;
    const staffY = isElectone
      ? { upper: 52, lower: 158, pedal: 260 }
      : { upper: 54, lower: 166, pedal: 166 };
    this.tierY = staffY;
    const logicalH = isElectone ? 372 : 306;

    // Pre-compute smart measure widths so dense 16th-note bars breathe beautifully!
    const keyHeaderExtra = 84 + Math.abs(score.keyFifths) * 14 + 34;
    const mWidths = [];
    for (let m = 0; m < score.totalMeasures; m += 1) {
      const mNotes = score.notes.filter(
        (n) => n.measureIndex === m && (isElectone || n.tier !== 'pedal')
      );
      const uniqueBeats = new Set(mNotes.map((n) => `${n.tier}:${Math.round(n.startBeat * 100)}`)).size;
      const baseW = Math.max(210, Math.min(460, 90 + uniqueBeats * (score.beatsPerMeasure >= 4 ? 26 : 30)));
      mWidths.push(m === 0 ? baseW + keyHeaderExtra : baseW);
    }

    const leftMargin = isElectone ? 42 : 34;
    const totalLogicalW = Math.max(760, leftMargin + mWidths.reduce((a, b) => a + b, 0) + 32);

    this.container.replaceChildren();
    const renderer = new VF.Renderer(this.container, VF.Renderer.Backends.SVG);
    renderer.resize(Math.ceil(totalLogicalW * scale), Math.ceil(logicalH * scale));
    const ctx = renderer.getContext();
    ctx.scale(scale, scale);

    this.svgEl = this.container.querySelector('svg');
    if (this.svgEl) {
      this.svgEl.classList.add('vf-score-svg');
      if (this.editMode) this.svgEl.classList.add('is-editing');
      this.svgHeight = logicalH;
    }

    const { Stave, StaveNote, Voice, Formatter, Beam, Accidental, Dot, StaveConnector, Annotation } = VF;

    let curX = leftMargin;

    for (let m = 0; m < score.totalMeasures; m += 1) {
      const w = mWidths[m];
      const barStartBeat = m * score.beatsPerMeasure;
      const barEndBeat = (m + 1) * score.beatsPerMeasure;

      const upperStave = new Stave(curX, staffY.upper, w);
      const lowerStave = new Stave(curX, staffY.lower, w);
      const pedalStave = isElectone ? new Stave(curX, staffY.pedal, w) : null;

      if (m === 0) {
        upperStave.addClef('treble').addKeySignature(keyStr).addTimeSignature(timeStr);
        lowerStave.addClef('bass').addKeySignature(keyStr).addTimeSignature(timeStr);
        if (pedalStave) {
          pedalStave.addClef('bass').addKeySignature(keyStr).addTimeSignature(timeStr);
        }
      }

      const ds = score.dsAlCoda;
      const isDoubleEnd = ds && (m === ds.toCodaMeasure || m === ds.dsMeasure);
      if (m === score.totalMeasures - 1) {
        upperStave.setEndBarType(VF.Barline.type.END);
        lowerStave.setEndBarType(VF.Barline.type.END);
        if (pedalStave) pedalStave.setEndBarType(VF.Barline.type.END);
      } else if (isDoubleEnd) {
        upperStave.setEndBarType(VF.Barline.type.DOUBLE);
        lowerStave.setEndBarType(VF.Barline.type.DOUBLE);
        if (pedalStave) pedalStave.setEndBarType(VF.Barline.type.DOUBLE);
      }

      // Draw crisp measure number cleanly at top left of upper stave
      upperStave.setMeasure(m + 1);
      upperStave.setContext(ctx).draw();
      lowerStave.setContext(ctx).draw();
      if (pedalStave) pedalStave.setContext(ctx).draw();

      // Draw authentic D.S. al Coda vector markings cleanly above all fingering annotations
      if (ds && this.svgEl) {
        const markY = 18;
        const drawCodaIcon = (cx, cy) => {
          const g = document.createElementNS(SVG_NS, 'g');
          g.setAttribute('class', 'vf-form-icon');
          const c = document.createElementNS(SVG_NS, 'circle');
          c.setAttribute('cx', String(cx));
          c.setAttribute('cy', String(cy));
          c.setAttribute('r', '5.5');
          const h = document.createElementNS(SVG_NS, 'line');
          h.setAttribute('x1', String(cx - 8));
          h.setAttribute('x2', String(cx + 8));
          h.setAttribute('y1', String(cy));
          h.setAttribute('y2', String(cy));
          const v = document.createElementNS(SVG_NS, 'line');
          v.setAttribute('x1', String(cx));
          v.setAttribute('x2', String(cx));
          v.setAttribute('y1', String(cy - 8.5));
          v.setAttribute('y2', String(cy + 8.5));
          g.append(c, h, v);
          this.svgEl.appendChild(g);
        };
        const drawSegnoIcon = (cx, cy) => {
          const g = document.createElementNS(SVG_NS, 'g');
          g.setAttribute('class', 'vf-form-icon');
          const t = document.createElementNS(SVG_NS, 'text');
          t.setAttribute('x', String(cx));
          t.setAttribute('y', String(cy + 6));
          t.setAttribute('text-anchor', 'middle');
          t.setAttribute('class', 'vf-segno-glyph');
          t.textContent = 'S';
          const slash = document.createElementNS(SVG_NS, 'line');
          slash.setAttribute('x1', String(cx - 6));
          slash.setAttribute('x2', String(cx + 6));
          slash.setAttribute('y1', String(cy + 6));
          slash.setAttribute('y2', String(cy - 7));
          const d1 = document.createElementNS(SVG_NS, 'circle');
          d1.setAttribute('cx', String(cx - 5.5));
          d1.setAttribute('cy', String(cy - 2));
          d1.setAttribute('r', '1.4');
          d1.setAttribute('class', 'vf-form-dot');
          const d2 = document.createElementNS(SVG_NS, 'circle');
          d2.setAttribute('cx', String(cx + 5.5));
          d2.setAttribute('cy', String(cy + 2));
          d2.setAttribute('r', '1.4');
          d2.setAttribute('class', 'vf-form-dot');
          g.append(t, slash, d1, d2);
          this.svgEl.appendChild(g);
        };
        const makeFormMark = (text, x, anchor = 'start') => {
          const el = document.createElementNS(SVG_NS, 'text');
          el.setAttribute('x', String(x));
          el.setAttribute('y', String(markY + 4));
          el.setAttribute('text-anchor', anchor);
          el.setAttribute('class', 'vf-form-mark');
          el.textContent = text;
          this.svgEl.appendChild(el);
        };
        if (m === ds.segnoMeasure) drawSegnoIcon(curX + 32, markY);
        if (m === ds.toCodaMeasure) {
          makeFormMark('To Coda', curX + w - 26, 'end');
          drawCodaIcon(curX + w - 12, markY);
        }
        if (m === ds.dsMeasure) makeFormMark('D.S. al Coda', curX + w - 8, 'end');
        if (m === ds.codaMeasure) {
          drawCodaIcon(curX + 26, markY);
          makeFormMark('Coda', curX + 40, 'start');
        }
      }

      // Draw left tier labels (UK/LK/PK or RH/LH) cleanly beside measure 1
      if (m === 0 && this.svgEl) {
        const makeTierTag = (text, y, fill) => {
          const el = document.createElementNS(SVG_NS, 'text');
          el.setAttribute('x', String(leftMargin - 22));
          el.setAttribute('y', String(y + 44));
          el.setAttribute('class', 'vf-tier-label');
          el.setAttribute('fill', fill);
          el.textContent = text;
          this.svgEl.appendChild(el);
        };
        makeTierTag(isElectone ? 'UK' : 'RH', staffY.upper, '#0e7490');
        makeTierTag(isElectone ? 'LK' : 'LH', staffY.lower, '#b45309');
        if (pedalStave) makeTierTag('PK', staffY.pedal, '#047857');
      }

      // Grand staff brace / Electone connectors
      const bottomStave = pedalStave || lowerStave;
      if (m === 0) {
        const brace = new StaveConnector(upperStave, isElectone ? lowerStave : bottomStave);
        brace.setType(StaveConnector.type.BRACE).setContext(ctx).draw();
        if (isElectone) {
          const bracket = new StaveConnector(upperStave, bottomStave);
          bracket.setType(StaveConnector.type.BRACKET).setContext(ctx).draw();
        }
        const leftLine = new StaveConnector(upperStave, bottomStave);
        leftLine.setType(StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
      }
      const rightLine = new StaveConnector(upperStave, bottomStave);
      rightLine.setType(
        m === score.totalMeasures - 1
          ? StaveConnector.type.BOLD_DOUBLE_RIGHT
          : isDoubleEnd
            ? StaveConnector.type.THIN_DOUBLE
            : StaveConnector.type.SINGLE_RIGHT
      );
      rightLine.setContext(ctx).draw();

      // Build VexFlow voices for this measure
      const mNotes = score.notes.filter((n) => n.measureIndex === m);
      const upperNotes = mNotes.filter((n) => n.tier === 'upper');
      const lowerNotes = mNotes.filter((n) => n.tier === 'lower');
      const pedalNotes = isElectone ? mNotes.filter((n) => n.tier === 'pedal') : [];

      const builtUpper = this._buildMeasureVoice(VF, upperNotes, 'treble', 'upper', barStartBeat, score.beatsPerMeasure, score.beatType);
      const builtLower = this._buildMeasureVoice(VF, lowerNotes, 'bass', 'lower', barStartBeat, score.beatsPerMeasure, score.beatType);
      const builtPedal = pedalStave
        ? this._buildMeasureVoice(VF, pedalNotes, 'bass', 'pedal', barStartBeat, score.beatsPerMeasure, score.beatType)
        : null;

      // Format all staves together vertically so chords align dead-straight!
      const voices = [builtUpper.voice, builtLower.voice];
      if (builtPedal) voices.push(builtPedal.voice);

      const noteStartX = upperStave.getNoteStartX();
      const noteEndX = upperStave.getNoteEndX();
      const formatW = Math.max(70, noteEndX - noteStartX - 18);

      const formatter = new Formatter();
      voices.forEach((v) => formatter.joinVoices([v]));
      formatter.format(voices, formatW);

      builtUpper.voice.draw(ctx, upperStave);
      builtLower.voice.draw(ctx, lowerStave);
      if (builtPedal && pedalStave) builtPedal.voice.draw(ctx, pedalStave);

      // Draw authentic beamed eighth/sixteenth groups!
      [...builtUpper.beams, ...builtLower.beams, ...(builtPedal ? builtPedal.beams : [])].forEach((beam) => {
        try {
          beam.setContext(ctx).draw();
        } catch {
          // Ignore edge-case single-note beams
        }
      });

      // Attach click handlers, note IDs, and exact beat-to-X tracking for the playhead!
      this.measureBounds.push({
        m,
        startBeat: barStartBeat,
        endBeat: barEndBeat,
        x0: noteStartX,
        x1: noteEndX - 6,
      });

      const registerMappings = (mappings) => {
        for (const { vfNote, sourceNotes, beat } of mappings) {
          const domEl = vfNote.getSVGElement();
          if (!domEl) continue;
          const tier = sourceNotes[0]?.tier || 'upper';
          domEl.classList.add('vf-note-clickable', `vf-tier-${tier}`);
          domEl.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (this.editMode && ev.shiftKey) this.onNoteDelete(sourceNotes[0]);
            else this.onNoteClick(sourceNotes[0]);
          });
          domEl.addEventListener('contextmenu', (ev) => {
            if (!this.editMode) return;
            ev.preventDefault();
            ev.stopPropagation();
            this.onNoteDelete(sourceNotes[0]);
          });
          for (const sn of sourceNotes) {
            this.noteGroups.set(sn.id, domEl);
          }
          try {
            const x = vfNote.getAbsoluteX();
            if (Number.isFinite(x)) {
              this.noteBeatX.push({ beat, x });
            }
          } catch {
            // Skip if coordinate unavailable
          }
        }
      };

      registerMappings(builtUpper.mappings);
      registerMappings(builtLower.mappings);
      if (builtPedal) registerMappings(builtPedal.mappings);

      curX += w;
    }

    // Deduplicate and sort playhead X calibration points
    this.noteBeatX.sort((a, b) => a.beat - b.beat);

    // Live vertical playhead line
    if (this.svgEl) {
      const startX = this.measureBounds[0]?.x0 ?? leftMargin + 80;
      this.playheadEl = document.createElementNS(SVG_NS, 'line');
      this.playheadEl.setAttribute('x1', String(startX));
      this.playheadEl.setAttribute('x2', String(startX));
      this.playheadEl.setAttribute('y1', '12');
      this.playheadEl.setAttribute('y2', String(logicalH - 12));
      this.playheadEl.setAttribute('class', 'vf-playhead');
      this.svgEl.appendChild(this.playheadEl);

      // Click anywhere on score to seek (or add note in Edit Mode)
      this.svgEl.addEventListener('click', (ev) => {
        const rect = this.svgEl.getBoundingClientRect();
        const sx = (ev.clientX - rect.left) / scale;
        const sy = (ev.clientY - rect.top) / scale;

        const mb = this.measureBounds.find((b) => sx >= b.x0 - 16 && sx <= b.x1 + 16);
        if (!mb) return;
        const frac = Math.max(0, Math.min(0.99, (sx - mb.x0) / Math.max(1, mb.x1 - mb.x0)));
        const beat = mb.startBeat + Math.round((frac * score.beatsPerMeasure) * 2) / 2;

        if (!this.editMode) {
          this.onNoteClick({ startBeat: beat, isSeekOnly: true });
          return;
        }

        let tier = 'upper';
        let clef = 'treble';
        let bottomY = staffY.upper + 80; // VexFlow default 40px staff height + 40px top pad
        if (isElectone && sy > staffY.pedal + 20) {
          tier = 'pedal';
          clef = 'pedal';
          bottomY = staffY.pedal + 80;
        } else if (sy > staffY.lower + 20) {
          tier = 'lower';
          clef = 'bass';
          bottomY = staffY.lower + 80;
        }
        const step = Math.round((bottomY - sy) / 5);
        const resolved = resolveStaffStep(step, clef, score.keyFifths);
        this.onStaffAddNote({ pitch: resolved.pitch, startBeat: beat, tier, resolved });
      });
    }
  }

  _buildMeasureVoice(VF, tierNotes, clef, tier, barStartBeat, beatsPerMeasure, beatType) {
    const { StaveNote, Voice, Beam, Accidental, Dot, Annotation } = VF;
    const vfNotes = [];
    const mappings = [];
    const beamableNotes = [];

    // Group simultaneous chord tones within 0.04 beats
    const sorted = [...tierNotes].sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
    const groups = [];
    for (const n of sorted) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(last.beat - n.startBeat) <= 0.04) {
        last.notes.push(n);
      } else {
        groups.push({ beat: n.startBeat, notes: [n] });
      }
    }

    let cursor = barStartBeat;
    const barEnd = barStartBeat + beatsPerMeasure;

    if (!groups.length) {
      // Full-bar rest
      const restDur = beatsPerMeasure === 3 ? 'hr' : beatsPerMeasure === 2 ? 'hr' : 'wr';
      const rn = new StaveNote({ clef, keys: [clef === 'bass' ? 'd/3' : 'b/4'], duration: restDur });
      if (beatsPerMeasure === 3) {
        Dot.buildAndAttach([rn], { all: true });
      }
      vfNotes.push(rn);
    } else {
      for (let gi = 0; gi < groups.length; gi += 1) {
        const g = groups[gi];
        // Fill leading rest gap cleanly
        if (g.beat > cursor + 0.2) {
          for (const rr of splitBeatsIntoRests(g.beat - cursor)) {
            const rest = new StaveNote({
              clef,
              keys: [clef === 'bass' ? 'd/3' : 'b/4'],
              duration: `${rr.dur}r`,
            });
            if (rr.dot) Dot.buildAndAttach([rest], { all: true });
            vfNotes.push(rest);
            cursor += rr.beats;
          }
        }

        // Prevent overflowing measure duration if adjacent voices overlap slightly
        const nextBeat = gi + 1 < groups.length ? groups[gi + 1].beat : barEnd;
        const maxAvail = Math.max(0.25, Math.min(barEnd - g.beat, nextBeat - g.beat));
        const rawDur = Math.min(g.notes[0].durationBeats, maxAvail);
        const q = quantizeDuration(rawDur);

        const keys = g.notes.map(noteToVexKey);
        const sn = new StaveNote({ clef, keys, duration: q.dur, autoStem: true });
        if (q.dot) Dot.buildAndAttach([sn], { all: true });

        // Attach written measure accidentals (sharps / flats / naturals)
        g.notes.forEach((n, idx) => {
          if (n.writtenAccidental !== null && n.writtenAccidental !== undefined) {
            const sym = n.writtenAccidental === 0 ? 'n' : alterToAscii(n.writtenAccidental);
            if (sym) sn.addModifier(new Accidental(sym), idx);
          }
        });

        // Clean non-overlapping fingering numbers + note letters (kept outside beam zones!)
        if (this.showNoteLabels) {
          const lbl = g.notes.length >= 2
            ? `${formatNoteLabel(g.notes[0], { showOctave: this.showOctaves, notationStyle: this.notationStyle })}+`
            : formatNoteLabel(g.notes[0], { showOctave: this.showOctaves, notationStyle: this.notationStyle });
          const lAnn = new Annotation(lbl);
          lAnn.setFont('monospace', 9, 'bold');
          lAnn.setVerticalJustification(
            tier === 'upper' ? Annotation.VerticalJustify.TOP : Annotation.VerticalJustify.BOTTOM
          );
          lAnn.setTextLine(tier === 'upper' ? 0 : 1.25);
          sn.addModifier(lAnn, 0);
        }
        if (this.showFingers && g.notes[0].finger) {
          const fTxt = tier === 'pedal'
            ? (g.notes[0].finger === 'heel' ? 'H' : 'T')
            : g.notes.map((n) => n.finger).filter(Boolean).join('');
          if (fTxt) {
            const fAnn = new Annotation(fTxt);
            fAnn.setFont('Arial', 9.5, 'bold');
            // Put upper fingering cleanly ABOVE the staff (never collides with downward beams!)
            fAnn.setVerticalJustification(
              tier === 'upper' ? Annotation.VerticalJustify.TOP : Annotation.VerticalJustify.BOTTOM
            );
            fAnn.setTextLine(tier === 'upper' ? (this.showNoteLabels ? 1.2 : 0) : 0);
            sn.addModifier(fAnn, 0);
          }
        }

        vfNotes.push(sn);
        mappings.push({ vfNote: sn, sourceNotes: g.notes, beat: g.beat });
        if (q.dur === '8' || q.dur === '16') {
          beamableNotes.push(sn);
        }
        cursor = Math.max(cursor + q.beats, g.beat + q.beats);
      }
    }

    const voice = new Voice({ numBeats: beatsPerMeasure, beatValue: beatType }).setStrict(false);
    voice.addTickables(vfNotes);

    let beams = [];
    try {
      beams = Beam.generateBeams(vfNotes.filter((n) => !n.isRest() && ['8', '16', '32'].includes(n.getDuration())), {
        beamRests: false,
      });
    } catch {
      beams = [];
    }

    return { voice, beams, mappings };
  }

  _beatToX(beat) {
    if (this.noteBeatX.length >= 2) {
      if (beat <= this.noteBeatX[0].beat) return this.noteBeatX[0].x;
      for (let i = 0; i < this.noteBeatX.length - 1; i += 1) {
        const a = this.noteBeatX[i];
        const b = this.noteBeatX[i + 1];
        if (beat >= a.beat && beat <= b.beat) {
          const span = b.beat - a.beat;
          const t = span > 0.0001 ? (beat - a.beat) / span : 0;
          return a.x + (b.x - a.x) * t;
        }
      }
    }
    const mb = this.measureBounds.find((b) => beat >= b.startBeat && beat <= b.endBeat) || this.measureBounds[this.measureBounds.length - 1];
    if (!mb) return 100;
    const t = Math.max(0, Math.min(1, (beat - mb.startBeat) / Math.max(0.001, mb.endBeat - mb.startBeat)));
    return mb.x0 + (mb.x1 - mb.x0) * t;
  }

  updatePlayhead(currentBeat, activeNoteIds) {
    if (!this.playheadEl || !this.score) return;
    const x = this._beatToX(currentBeat);
    this.playheadEl.setAttribute('x1', String(x));
    this.playheadEl.setAttribute('x2', String(x));

    for (const id of this.lastActiveIds) {
      if (!activeNoteIds.has(id)) {
        this.noteGroups.get(id)?.classList.remove('is-playing');
      }
    }
    for (const id of activeNoteIds) {
      if (!this.lastActiveIds.has(id)) {
        this.noteGroups.get(id)?.classList.add('is-playing');
      }
    }
    this.lastActiveIds = new Set(activeNoteIds);

    // Keep playhead comfortably in view with generous lookahead across long scores
    const scale = this.instrument === 'electone' ? 0.84 : 0.98;
    const pxX = x * scale;
    const viewW = this.container.clientWidth;
    if (viewW > 0 && (pxX > this.container.scrollLeft + viewW * 0.68 || pxX < this.container.scrollLeft + 48)) {
      this.container.scrollLeft = Math.max(0, pxX - viewW * 0.22);
    }
  }
}
