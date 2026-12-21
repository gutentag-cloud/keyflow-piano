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
import { isNoteAccented } from './dynamics.js';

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

    // Dynamically size vertical lanes from actual score pitch extremes so high
    // ledger lines (e.g. F𝄪7 / G♯7), low notes (B0 / D♯1), beams, tuplets, and
    // form markings NEVER clip or collide with adjacent staves.
    let maxTrebleAboveF5 = 0; // diatonic steps above F5
    let maxTrebleBelowE4 = 0; // diatonic steps below E4
    let maxBassAboveA3 = 0;   // diatonic steps above A3
    let maxBassBelowG2 = 0;   // diatonic steps below G2
    for (const n of score.notes) {
      if (!isElectone && n.tier === 'pedal') continue;
      if (n.tier === 'upper') {
        maxTrebleAboveF5 = Math.max(maxTrebleAboveF5, n.diatonicIndex - 38); // F5 = 5*7+3 = 38
        maxTrebleBelowE4 = Math.max(maxTrebleBelowE4, 30 - n.diatonicIndex); // E4 = 4*7+2 = 30
      } else {
        maxBassAboveA3 = Math.max(maxBassAboveA3, n.diatonicIndex - 26); // A3 = 3*7+5 = 26
        maxBassBelowG2 = Math.max(maxBassBelowG2, 18 - n.diatonicIndex); // G2 = 2*7+4 = 18
      }
    }

    const hasAnyLabel = this.showNoteLabels || this.showFingers;
    const targetFitH = 358;
    const dsPad = score.dsAlCoda ? 26 : 10;

    // Two-pass vertical layout so scale-compensated note labels (~12px visual)
    // and finger numbers (~10px visual) ALWAYS fit crisply with zero clipping!
    const computeLayout = (notePx, fingerPx) => {
      const topExtra = this.showNoteLabels
        ? Math.ceil(notePx * 1.45 + (this.showFingers ? fingerPx * 1.25 : 6) + 12)
        : (this.showFingers ? Math.ceil(fingerPx * 1.35 + 10) : 12);
      const botExtra = this.showNoteLabels
        ? Math.ceil(notePx * 1.65 + (this.showFingers ? fingerPx * 1.35 : 6) + 18)
        : (this.showFingers ? Math.ceil(fingerPx * 1.35 + 8) : 10);
      const trebleTopClear = Math.max(26, maxTrebleAboveF5 * 5 + topExtra);
      const upperY = dsPad + trebleTopClear;
      const dynLane = (score.dynamics?.length || score.hairpins?.length) ? 18 : 0;
      const gapBase = isElectone ? 104 : 118;
      const gapLabelPad = hasAnyLabel ? Math.ceil(notePx * 0.9 + (this.showFingers ? fingerPx * 0.7 : 0)) : 0;
      const trebleToBassGap = Math.max(
        gapBase + gapLabelPad + dynLane,
        (isElectone ? 92 : 100) + gapLabelPad + dynLane + Math.min(isElectone ? 30 : 44, maxTrebleBelowE4 * 4.5) + Math.min(isElectone ? 26 : 36, maxBassAboveA3 * 4)
      );
      const lowerY = upperY + trebleToBassGap;
      const pedalGapPad = (isElectone && hasAnyLabel) ? Math.ceil(notePx * 0.7) : 0;
      const pedalY = lowerY + Math.max(100 + pedalGapPad, 84 + pedalGapPad + Math.min(34, maxBassBelowG2 * 3.8));
      const bottomPad = Math.max(58, 44 + maxBassBelowG2 * 5 + botExtra);
      const totalH = (isElectone ? pedalY : lowerY) + 40 + bottomPad;
      const sc = isElectone
        ? Math.max(0.51, Math.min(0.84, targetFitH / totalH))
        : Math.max(0.61, Math.min(1.0, targetFitH / totalH));
      return { upperY, lowerY, pedalY, totalH, sc };
    };

    const prov = computeLayout(13.5, 11);
    const noteFontPx = Math.round(Math.max(12.8, Math.min(18.5, 12.2 / prov.sc)) * 10) / 10;
    const fingerFontPx = Math.round(Math.max(10.8, Math.min(15.2, 10.1 / prov.sc)) * 10) / 10;
    const accentFontPx = Math.round(Math.max(12, Math.min(17, 11.2 / prov.sc)) * 10) / 10;
    this.labelMetrics = { noteFontPx, fingerFontPx, accentFontPx };

    const layout = computeLayout(noteFontPx, fingerFontPx);
    const staffY = { upper: layout.upperY, lower: layout.lowerY, pedal: layout.pedalY };
    this.tierY = staffY;
    const logicalH = layout.totalH;
    // Fit entire staff vertically inside the 378px split pane so Piano & Electone PK never clip!
    const scale = layout.sc;
    this.renderScale = scale;

    // Smart per-measure widths based on max concurrent voice density, accidentals,
    // and enlarged note-label widths — prevents dense sextuplets (e.g. Bar 48) from overflowing barlines!
    const keyHeaderExtra = 84 + Math.abs(score.keyFifths) * 14 + 34;
    const mWidths = [];
    for (let m = 0; m < score.totalMeasures; m += 1) {
      const mNotes = score.notes.filter(
        (n) => n.measureIndex === m && (isElectone || n.tier !== 'pedal')
      );
      const countEvents = (tier) => {
        const buckets = new Set(mNotes.filter((n) => n.tier === tier).map((n) => Math.round(n.startBeat * 100)));
        return buckets.size;
      };
      const upperEvents = countEvents('upper');
      const lowerEvents = countEvents('lower');
      const pedalEvents = isElectone ? countEvents('pedal') : 0;
      const maxEvents = Math.max(1, upperEvents, lowerEvents, pedalEvents);
      const doubleAccs = mNotes.filter((n) => n.writtenAccidental === 2 || n.writtenAccidental === -2).length;
      const singleAccs = mNotes.filter((n) => n.writtenAccidental === 1 || n.writtenAccidental === -1 || n.writtenAccidental === 0).length;
      let labelExtra = 0;
      if (this.showNoteLabels && maxEvents >= 6) {
        const avgChars = this.notationStyle === 'solfege' ? 3.8 : (this.showOctaves ? 3.0 : 2.0);
        const chordEvents = mNotes.filter((n, idx, arr) =>
          arr.findIndex((o) => o.tier === n.tier && Math.abs(o.startBeat - n.startBeat) <= 0.04) !== idx
        ).length;
        const perEventW = avgChars * noteFontPx * 0.72 + 8;
        const neededW = maxEvents * perEventW + Math.min(260, chordEvents * 10);
        const defaultW = 108 + maxEvents * 24;
        labelExtra = Math.max(0, Math.min(620, Math.ceil(neededW - defaultW + 30)));
      } else if (this.showFingers && maxEvents >= 10) {
        labelExtra = maxEvents * 5;
      }
      const baseW = Math.max(220, Math.min(1560, 108 + maxEvents * 24 + labelExtra + doubleAccs * 14 + singleAccs * 5));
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

    const { Stave, Formatter, StaveConnector } = VF;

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
      const formatW = Math.max(70, noteEndX - noteStartX - 28);

      const formatter = new Formatter();
      voices.forEach((v) => formatter.joinVoices([v]));
      formatter.format(voices, formatW);

      builtUpper.voice.draw(ctx, upperStave);
      builtLower.voice.draw(ctx, lowerStave);
      if (builtPedal && pedalStave) builtPedal.voice.draw(ctx, pedalStave);

      // Draw authentic beamed 8th/16th/32nd/sextuplet groups & real 6-tuplet brackets!
      [...builtUpper.beams, ...builtLower.beams, ...(builtPedal ? builtPedal.beams : [])].forEach((beam) => {
        try {
          beam.setContext(ctx).draw();
        } catch {
          // Ignore edge-case single-note beams
        }
      });
      [...builtUpper.tuplets, ...builtLower.tuplets, ...(builtPedal ? builtPedal.tuplets : [])].forEach((tuplet) => {
        try {
          tuplet.setContext(ctx).draw();
        } catch {
          // Ignore edge-case tuplet draw errors
        }
      });

      // Draw note letters, fingerings, & subtle accents strictly OUTSIDE beams/stems/tuplets!
      if (this.svgEl) {
        this._drawTierLabels(builtUpper.mappings, upperStave, 'upper');
        this._drawTierLabels(builtLower.mappings, lowerStave, 'lower');
        if (builtPedal && pedalStave) this._drawTierLabels(builtPedal.mappings, pedalStave, 'pedal');
      }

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

    // Draw engraved dynamics (pp, p, mp, mf, f, ff) & hairpins (< / > / cresc.) in the inter-staff lane!
    if (this.svgEl && (score.dynamics?.length || score.hairpins?.length)) {
      const dynY = Math.round((staffY.upper + 80 + staffY.lower + 40) / 2);
      for (const d of score.dynamics || []) {
        const x = this._beatToX(d.beat);
        if (!Number.isFinite(x)) continue;
        const el = document.createElementNS(SVG_NS, 'text');
        el.setAttribute('x', String(x + 2));
        el.setAttribute('y', String(dynY + 5));
        el.setAttribute('class', `vf-dynamic-mark vf-dyn-${d.mark}`);
        el.textContent = d.mark;
        this.svgEl.appendChild(el);
      }
      for (const h of score.hairpins || []) {
        const x1 = this._beatToX(h.startBeat) + 8;
        const x2 = Math.max(x1 + 26, this._beatToX(h.endBeat) - 10);
        if (!Number.isFinite(x1) || !Number.isFinite(x2)) continue;
        if (h.text) {
          const t = document.createElementNS(SVG_NS, 'text');
          t.setAttribute('x', String(x1));
          t.setAttribute('y', String(dynY + 4));
          t.setAttribute('class', 'vf-hairpin-text');
          t.textContent = h.text;
          this.svgEl.appendChild(t);
          // Dashed continuation line across multi-bar cresc. (e.g. Bars 37-39)
          const dash = document.createElementNS(SVG_NS, 'line');
          dash.setAttribute('x1', String(x1 + 42));
          dash.setAttribute('x2', String(x2));
          dash.setAttribute('y1', String(dynY));
          dash.setAttribute('y2', String(dynY));
          dash.setAttribute('class', 'vf-hairpin-dash');
          this.svgEl.appendChild(dash);
        } else {
          const g = document.createElementNS(SVG_NS, 'g');
          g.setAttribute('class', 'vf-hairpin');
          const l1 = document.createElementNS(SVG_NS, 'line');
          const l2 = document.createElementNS(SVG_NS, 'line');
          if (h.type === 'dim') {
            l1.setAttribute('x1', String(x1)); l1.setAttribute('y1', String(dynY - 5));
            l1.setAttribute('x2', String(x2)); l1.setAttribute('y2', String(dynY));
            l2.setAttribute('x1', String(x1)); l2.setAttribute('y1', String(dynY + 5));
            l2.setAttribute('x2', String(x2)); l2.setAttribute('y2', String(dynY));
          } else {
            l1.setAttribute('x1', String(x1)); l1.setAttribute('y1', String(dynY));
            l1.setAttribute('x2', String(x2)); l2.setAttribute('y1', String(dynY));
            l1.setAttribute('y2', String(dynY - 5));
            l2.setAttribute('x1', String(x1));
            l2.setAttribute('x2', String(x2)); l2.setAttribute('y2', String(dynY + 5));
          }
          g.append(l1, l2);
          this.svgEl.appendChild(g);
        }
      }
    }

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

  _drawTierLabels(mappings, stave, tier) {
    if (!mappings.length || !this.svgEl) return;
    const isUpper = tier === 'upper';
    const staveTopY = stave.getYForLine(0);
    const staveBotY = stave.getYForLine(4);

    // Compute clear per-beam-group bounding lane so labels flow smoothly
    // strictly OUTSIDE beams, stems, ledger lines, and tuplet brackets!
    const groupTop = new Map();
    const groupBot = new Map();
    for (const m of mappings) {
      const ys = m.vfNote.getYs();
      let topY = Math.min(staveTopY, ...ys) - 8;
      let botY = Math.max(staveBotY, ...ys) + 8;
      try {
        const ext = m.vfNote.getStemExtents();
        if (Number.isFinite(ext.topY)) topY = Math.min(topY, ext.topY);
        if (Number.isFinite(ext.baseY)) botY = Math.max(botY, ext.baseY);
      } catch {
        // Fallback to notehead Ys
      }
      const beamExtra = m.vfNote.getDuration() === '32' ? 24 : m.vfNote.getDuration() === '16' ? 18 : 12;
      const tupExtra = m.inTuplet ? 16 : 0;
      const stemDir = m.vfNote.getStemDirection();
      if (stemDir >= 0) topY -= beamExtra + (isUpper ? tupExtra : 0);
      else botY += beamExtra + (!isUpper ? tupExtra : 0);
      if (m.inTuplet && isUpper) topY -= 16;
      if (m.inTuplet && !isUpper) botY = Math.max(botY + 18, staveBotY + 30);

      const gk = m.beamGroupKey;
      groupTop.set(gk, Math.min(groupTop.has(gk) ? groupTop.get(gk) : Infinity, topY));
      groupBot.set(gk, Math.max(groupBot.has(gk) ? groupBot.get(gk) : -Infinity, botY));
    }

    const { noteFontPx = 14, fingerFontPx = 11.5, accentFontPx = 12.5 } = this.labelMetrics || {};
    const fingerGap = Math.round((noteFontPx * 0.94 + 2.5) * 10) / 10;
    const accentGap = Math.round((fingerFontPx * 0.95 + 2.5) * 10) / 10;
    const staggerStep = Math.round((noteFontPx * 0.92 + (this.showFingers ? fingerFontPx * 0.98 + 4 : 3)) * 10) / 10;
    let prevLabelRightX = -Infinity;
    let prevStagger = 0;

    for (const m of mappings) {
      const cx = m.vfNote.getAbsoluteX() + 5.5;
      if (!Number.isFinite(cx)) continue;
      const gk = m.beamGroupKey;
      const baseTopY = Math.max(isUpper ? 38 : 22, groupTop.get(gk) - 5);
      const baseBotY = Math.min(this.svgHeight - 20, groupBot.get(gk) + Math.round(noteFontPx * 0.98 + 2));

      const fTxt = (this.showFingers && m.sourceNotes[0]?.finger)
        ? (tier === 'pedal'
          ? (m.sourceNotes[0].finger === 'heel' ? 'H' : 'T')
          : m.sourceNotes.map((n) => n.finger).filter(Boolean).join(''))
        : '';

      let lbl = '';
      let staggerRow = 0;
      if (this.showNoteLabels) {
        lbl = m.sourceNotes.length >= 2
          ? `${formatNoteLabel(m.sourceNotes[0], { showOctave: this.showOctaves, notationStyle: this.notationStyle })}+`
          : formatNoteLabel(m.sourceNotes[0], { showOctave: this.showOctaves, notationStyle: this.notationStyle });
        const labelHalfW = lbl.length * noteFontPx * 0.42;
        const fingerHalfW = fTxt.length * fingerFontPx * 0.34;
        const halfW = Math.max(labelHalfW, fingerHalfW);
        if (cx - halfW < prevLabelRightX + 4 && prevStagger === 0) {
          staggerRow = 1;
        }
        prevLabelRightX = cx + halfW;
        prevStagger = staggerRow;
      }

      const labelY = isUpper
        ? Math.max(30, baseTopY - staggerRow * staggerStep)
        : Math.min(this.svgHeight - (fTxt ? fingerGap + 5 : 8), baseBotY + staggerRow * staggerStep);

      if (this.showNoteLabels && lbl) {
        const el = document.createElementNS(SVG_NS, 'text');
        el.setAttribute('x', String(cx));
        el.setAttribute('y', String(labelY));
        el.setAttribute('class', 'vf-note-label');
        el.style.fontSize = `${noteFontPx}px`;
        el.textContent = lbl;
        this.svgEl.appendChild(el);
      }

      let hasFinger = false;
      let fingerY = labelY;
      if (fTxt) {
        hasFinger = true;
        fingerY = isUpper
          ? (this.showNoteLabels ? labelY - fingerGap : baseTopY)
          : (this.showNoteLabels ? labelY + fingerGap : baseBotY);
        const el = document.createElementNS(SVG_NS, 'text');
        el.setAttribute('x', String(cx));
        el.setAttribute('y', String(Math.max(24, Math.min(this.svgHeight - 5, fingerY))));
        el.setAttribute('class', `vf-finger-label vf-finger-${tier}`);
        el.style.fontSize = `${fingerFontPx}px`;
        el.textContent = fTxt;
        this.svgEl.appendChild(el);
      }

      // Subtle engraved accent mark (>) strictly above/below labels & fingerings
      if (this.score && m.sourceNotes.some((sn) => isNoteAccented(this.score, sn))) {
        const accEl = document.createElementNS(SVG_NS, 'text');
        accEl.setAttribute('x', String(cx));
        const accY = isUpper
          ? Math.max(22, (hasFinger ? fingerY : (this.showNoteLabels ? labelY : baseTopY)) - accentGap)
          : Math.min(this.svgHeight - 3, (hasFinger ? fingerY : (this.showNoteLabels ? labelY : baseBotY)) + accentGap);
        accEl.setAttribute('y', String(accY));
        accEl.setAttribute('class', 'vf-accent-mark');
        accEl.style.fontSize = `${accentFontPx}px`;
        accEl.textContent = '>';
        this.svgEl.appendChild(accEl);
      }
    }
  }

  _buildMeasureVoice(VF, tierNotes, clef, tier, barStartBeat, beatsPerMeasure, beatType) {
    const { StaveNote, Voice, Beam, Accidental, Dot, Tuplet, Fraction } = VF;
    const vfNotes = [];
    const mappings = [];
    const beams = [];
    const tuplets = [];
    const regularBeamNotes = [];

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
      const restDur = beatsPerMeasure === 3 ? 'hr' : beatsPerMeasure === 2 ? 'hr' : 'wr';
      const rn = new StaveNote({ clef, keys: [clef === 'bass' ? 'd/3' : 'b/4'], duration: restDur });
      if (beatsPerMeasure === 3) Dot.buildAndAttach([rn], { all: true });
      vfNotes.push(rn);
    } else {
      let gi = 0;
      while (gi < groups.length) {
        const g = groups[gi];
        // Fill leading/internal rest gap cleanly
        if (g.beat > cursor + 0.18) {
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

        // Detect true 6:4 sextuplets (6 consecutive ~1/6-beat notes starting on a beat boundary!)
        const isOnBeat = Math.abs((g.beat - barStartBeat) - Math.round(g.beat - barStartBeat)) < 0.035;
        let isSextuplet = isOnBeat && gi + 5 < groups.length;
        if (isSextuplet) {
          for (let k = 0; k < 6; k += 1) {
            const tk = groups[gi + k];
            const expected = g.beat + k / 6;
            if (Math.abs(tk.beat - expected) > 0.03 || Math.abs(tk.notes[0].durationBeats - 1 / 6) > 0.035) {
              isSextuplet = false;
              break;
            }
          }
        }

        if (isSextuplet) {
          const tNotes = [];
          const bKey = `tup-${Math.round(g.beat * 100)}`;
          for (let k = 0; k < 6; k += 1) {
            const tk = groups[gi + k];
            const keys = tk.notes.map(noteToVexKey);
            const sn = new StaveNote({ clef, keys, duration: '16', autoStem: true });
            tk.notes.forEach((n, idx) => {
              if (n.writtenAccidental !== null && n.writtenAccidental !== undefined) {
                const sym = n.writtenAccidental === 0 ? 'n' : alterToAscii(n.writtenAccidental);
                if (sym) sn.addModifier(new Accidental(sym), idx);
              }
            });
            vfNotes.push(sn);
            tNotes.push(sn);
            mappings.push({ vfNote: sn, sourceNotes: tk.notes, beat: tk.beat, beamGroupKey: bKey, inTuplet: true });
          }
          let beamDir = tier === 'upper' ? 1 : -1;
          try {
            const beam = new Beam(tNotes);
            if (typeof beam.getStemDirection === 'function') beamDir = beam.getStemDirection();
            beams.push(beam);
          } catch {
            // Skip malformed beam
          }
          // Render clean engraved "6" (never "6:4") anchored on the beam side
          // so ascending high-ledger sextuplets (e.g. Bar 48 Beat 4) never collide with note labels!
          const tup = new Tuplet(tNotes, {
            numNotes: 6,
            notesOccupied: 4,
            ratioed: false,
            bracketed: false,
          });
          tup.setTupletLocation(beamDir < 0 ? Tuplet.LOCATION_BOTTOM : Tuplet.LOCATION_TOP);
          tuplets.push(tup);
          cursor = g.beat + 1;
          gi += 6;
          continue;
        }

        // Detect true 3:2 eighth-note triplets (e.g. Moonlight Sonata, Chopin Nocturne, Clair de Lune)
        let isTriplet = isOnBeat && gi + 2 < groups.length;
        if (isTriplet) {
          for (let k = 0; k < 3; k += 1) {
            const tk = groups[gi + k];
            const expected = g.beat + k / 3;
            if (Math.abs(tk.beat - expected) > 0.03 || Math.abs(tk.notes[0].durationBeats - 1 / 3) > 0.05) {
              isTriplet = false;
              break;
            }
          }
        }

        if (isTriplet) {
          const tNotes = [];
          const bKey = `tri-${Math.round(g.beat * 100)}`;
          for (let k = 0; k < 3; k += 1) {
            const tk = groups[gi + k];
            const keys = tk.notes.map(noteToVexKey);
            const sn = new StaveNote({ clef, keys, duration: '8', autoStem: true });
            tk.notes.forEach((n, idx) => {
              if (n.writtenAccidental !== null && n.writtenAccidental !== undefined) {
                const sym = n.writtenAccidental === 0 ? 'n' : alterToAscii(n.writtenAccidental);
                if (sym) sn.addModifier(new Accidental(sym), idx);
              }
            });
            vfNotes.push(sn);
            tNotes.push(sn);
            mappings.push({ vfNote: sn, sourceNotes: tk.notes, beat: tk.beat, beamGroupKey: bKey, inTuplet: true });
          }
          let beamDir = tier === 'upper' ? 1 : -1;
          try {
            const beam = new Beam(tNotes);
            if (typeof beam.getStemDirection === 'function') beamDir = beam.getStemDirection();
            beams.push(beam);
          } catch {
            // Skip malformed beam
          }
          const tup = new Tuplet(tNotes, {
            numNotes: 3,
            notesOccupied: 2,
            ratioed: false,
            bracketed: false,
          });
          tup.setTupletLocation(beamDir < 0 ? Tuplet.LOCATION_BOTTOM : Tuplet.LOCATION_TOP);
          tuplets.push(tup);
          cursor = g.beat + 1;
          gi += 3;
          continue;
        }

        // Standard note/chord event
        const nextBeat = gi + 1 < groups.length ? groups[gi + 1].beat : barEnd;
        const maxAvail = Math.max(0.125, Math.min(barEnd - g.beat, nextBeat - g.beat));
        const rawDur = Math.min(g.notes[0].durationBeats, maxAvail);
        const q = quantizeDuration(rawDur);

        const keys = g.notes.map(noteToVexKey);
        const sn = new StaveNote({ clef, keys, duration: q.dur, autoStem: true });
        if (q.dot) Dot.buildAndAttach([sn], { all: true });

        g.notes.forEach((n, idx) => {
          if (n.writtenAccidental !== null && n.writtenAccidental !== undefined) {
            const sym = n.writtenAccidental === 0 ? 'n' : alterToAscii(n.writtenAccidental);
            if (sym) sn.addModifier(new Accidental(sym), idx);
          }
        });

        const beatIdx = Math.floor((g.beat - barStartBeat) + 0.001);
        vfNotes.push(sn);
        mappings.push({ vfNote: sn, sourceNotes: g.notes, beat: g.beat, beamGroupKey: `b-${beatIdx}`, inTuplet: false });
        if (['8', '16', '32'].includes(q.dur)) {
          regularBeamNotes.push(sn);
        }
        cursor = Math.max(cursor + q.beats, g.beat + q.beats);
        gi += 1;
      }

      // Fill trailing rests cleanly (e.g. Bar 49 F𝄪7 eighth + rests)
      if (barEnd > cursor + 0.2) {
        for (const rr of splitBeatsIntoRests(barEnd - cursor)) {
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
    }

    const voice = new Voice({ numBeats: beatsPerMeasure, beatValue: beatType }).setStrict(false);
    voice.addTickables(vfNotes);

    if (regularBeamNotes.length >= 2) {
      try {
        const autoBeams = Beam.generateBeams(regularBeamNotes, {
          groups: [new Fraction(1, 4)],
          beamRests: false,
        });
        beams.push(...autoBeams);
      } catch {
        // Fallback without custom groups
      }
    }

    return { voice, beams, tuplets, mappings };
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
    const scale = this.renderScale || (this.instrument === 'electone' ? 0.84 : 0.98);
    const pxX = x * scale;
    const viewW = this.container.clientWidth;
    if (viewW > 0 && (pxX > this.container.scrollLeft + viewW * 0.68 || pxX < this.container.scrollLeft + 48)) {
      this.container.scrollLeft = Math.max(0, pxX - viewW * 0.22);
    }
  }
}
