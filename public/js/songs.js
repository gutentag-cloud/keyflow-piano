/**
 * Curated Electone 3-Tier (UK / LK / PK) & Piano Practice Library
 * Features:
 *   1. "Pulse" (Electone Style Study inspired by Tony Ann) — G# minor (5 sharps), 87 BPM, G#m–E–B–F#
 *   2. "Summer" (Electone Theme Study inspired by Joe Hisaishi) — D major (2 sharps), 92 BPM, D–G–A–Bm
 *   3. Classic repertoire arranged for Upper Manual, Lower Manual, and Pedalboard
 */

import { normalizeScore } from './musicTheory.js';
import { PULSE_TONY_ANN_RAW } from './pulseTonyAnn.js';
import { PUBLIC_DOMAIN_SONGS_RAW } from './publicDomainSongs.js';

function voice(items, tier) {
  const out = [];
  let beat = 0;
  for (const item of items) {
    if (item[0] === 'R') {
      beat += item[1];
      continue;
    }
    const pitches = Array.isArray(item[0]) ? item[0] : [item[0]];
    const dur = item[1];
    for (const p of pitches) {
      out.push({ pitch: p, startBeat: beat, durationBeats: dur, tier });
    }
    beat += dur;
  }
  return out;
}

const RAW_SONGS = [
  PULSE_TONY_ANN_RAW,
  {
    id: 'pulse-gsharp-minor',
    title: 'Pulse — Easy Electone Study',
    composer: 'Style of Tony Ann (G♯m · 5♯)',
    note: 'Original educational Electone study capturing the driving 87 BPM pulse, G♯m–E–B–F♯ progression, and 5-sharp key signature.',
    difficulty: 'Intermediate',
    keyFifths: 5, // 5 sharps: F#, C#, G#, D#, A# (B major / G# minor)
    mode: 'minor',
    beatsPerMeasure: 4,
    beatType: 4,
    bpm: 87,
    skipAutoPedal: true,
    dynamics: [{ beat: 0, mark: 'mp' }, { beat: 16, mark: 'mf' }, { beat: 28, mark: 'f' }],
    hairpins: [{ startBeat: 12, endBeat: 16, type: 'cresc', from: 'mp', to: 'mf' }],
    notes: [
      // Upper Manual (UK): hypnotic pulsing ostinato rising into neoclassical soaring theme
      ...voice([
        // Bar 1: G#m pulse ostinato
        ['D#5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        ['D#5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        ['E5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        ['D#5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        // Bar 2: E major lift
        ['E5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        ['E5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        ['F#5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        ['E5', 0.25], ['B4', 0.25], ['G#4', 0.25], ['B4', 0.25],
        // Bar 3: B major radiant arch
        ['F#5', 0.25], ['D#5', 0.25], ['B4', 0.25], ['D#5', 0.25],
        ['F#5', 0.25], ['D#5', 0.25], ['B4', 0.25], ['D#5', 0.25],
        ['G#5', 0.25], ['D#5', 0.25], ['B4', 0.25], ['D#5', 0.25],
        ['F#5', 0.25], ['D#5', 0.25], ['B4', 0.25], ['D#5', 0.25],
        // Bar 4: F# major shimmering tension
        ['C#5', 0.25], ['A#4', 0.25], ['F#4', 0.25], ['A#4', 0.25],
        ['D#5', 0.25], ['A#4', 0.25], ['F#4', 0.25], ['A#4', 0.25],
        ['F#5', 0.5], ['D#5', 0.5], ['C#5', 0.5], ['A#4', 0.5],
        // Bar 5: Expressive octave melody over G#m
        [['B4', 'G#5'], 1], ['F#5', 0.5], ['D#5', 0.5],
        ['D#5', 1], ['B4', 0.5], ['C#5', 0.5],
        // Bar 6: E major soaring response
        [['G#4', 'E5'], 1], ['D#5', 0.5], ['B4', 0.5],
        ['C#5', 1], ['D#5', 0.5], ['E5', 0.5],
        // Bar 7: B major bright climb
        [['D#5', 'F#5'], 1], ['G#5', 0.5], ['F#5', 0.5],
        ['D#5', 1], ['B4', 0.5], ['D#5', 0.5],
        // Bar 8: F# resolve cadence
        [['A#4', 'C#5'], 1.5], ['D#5', 0.5], ['F#5', 1], ['D#5', 1],
      ], 'upper'),
      // Lower Manual (LK): rich Electone pulsing accompaniment chords
      ...voice([
        [['G#3', 'B3', 'D#4'], 1], [['G#3', 'B3', 'D#4'], 1], [['G#3', 'B3', 'D#4'], 1], [['G#3', 'B3', 'D#4'], 1],
        [['G#3', 'B3', 'E4'], 1], [['G#3', 'B3', 'E4'], 1], [['G#3', 'B3', 'E4'], 1], [['G#3', 'B3', 'E4'], 1],
        [['F#3', 'B3', 'D#4'], 1], [['F#3', 'B3', 'D#4'], 1], [['F#3', 'B3', 'D#4'], 1], [['F#3', 'B3', 'D#4'], 1],
        [['F#3', 'A#3', 'C#4'], 1], [['F#3', 'A#3', 'C#4'], 1], [['F#3', 'A#3', 'C#4'], 2],
        ['G#3', 0.5], ['D#4', 0.5], ['B3', 0.5], ['D#4', 0.5], ['G#3', 0.5], ['D#4', 0.5], ['B3', 0.5], ['D#4', 0.5],
        ['E3', 0.5], ['B3', 0.5], ['G#3', 0.5], ['B3', 0.5], ['E3', 0.5], ['B3', 0.5], ['G#3', 0.5], ['B3', 0.5],
        ['B3', 0.5], ['F#4', 0.5], ['D#4', 0.5], ['F#4', 0.5], ['B3', 0.5], ['F#4', 0.5], ['D#4', 0.5], ['F#4', 0.5],
        ['F#3', 0.5], ['C#4', 0.5], ['A#3', 0.5], ['C#4', 0.5], [['F#3', 'A#3', 'C#4'], 2],
      ], 'lower'),
      // Pedalboard (PK): deep driving root-fifth bass line
      ...voice([
        ['G#2', 1.5], ['G#2', 0.5], ['D#3', 1], ['G#2', 1],
        ['E2', 1.5], ['E2', 0.5], ['B2', 1], ['E2', 1],
        ['B2', 1.5], ['B2', 0.5], ['F#2', 1], ['B2', 1],
        ['F#2', 1.5], ['F#2', 0.5], ['C#3', 1], ['F#2', 1],
        ['G#2', 2], ['D#3', 2],
        ['E2', 2], ['B2', 2],
        ['B2', 2], ['F#2', 2],
        ['F#2', 2], ['A#2', 2],
      ], 'pedal'),
    ],
  },
  {
    id: 'summer-d-major',
    title: 'Summer — Electone Study',
    composer: 'Style of Joe Hisaishi (D Major · 2♯)',
    note: 'Original educational Electone study in D Major (F♯, C♯) with a sunny bouncy rhythm and Bm–G–A–D harmonic feel.',
    difficulty: 'Beginner',
    keyFifths: 2, // 2 sharps: F#, C#
    mode: 'major',
    beatsPerMeasure: 4,
    beatType: 4,
    bpm: 94,
    skipAutoPedal: true,
    dynamics: [{ beat: 0, mark: 'mf' }, { beat: 16, mark: 'mp' }, { beat: 28, mark: 'f' }],
    hairpins: [{ startBeat: 24, endBeat: 28, type: 'cresc', from: 'mp', to: 'f' }],
    notes: [
      // Upper Manual (UK): bright staccato-feeling sunny melody in D major
      ...voice([
        // Bar 1: D major crisp intro bounce
        ['F#4', 0.5], ['A4', 0.5], ['D5', 0.5], ['A4', 0.5],
        ['F#5', 0.5], ['E5', 0.5], ['D5', 0.5], ['A4', 0.5],
        // Bar 2: G major lifting phrase
        ['B4', 0.5], ['D5', 0.5], ['G5', 0.5], ['F#5', 0.5],
        ['E5', 0.5], ['D5', 0.5], ['B4', 1],
        // Bar 3: A major crisp bounce
        ['C#5', 0.5], ['E5', 0.5], ['A5', 0.5], ['G5', 0.5],
        ['F#5', 0.5], ['E5', 0.5], ['C#5', 1],
        // Bar 4: D major cheerful cadence
        ['D5', 0.5], ['F#5', 0.5], ['A5', 1],
        ['F#5', 0.5], ['E5', 0.5], ['D5', 1],
        // Bar 5: Bm wistful turn
        ['D5', 1], ['F#5', 0.5], ['E5', 0.5],
        ['D5', 0.5], ['B4', 0.5], ['F#4', 1],
        // Bar 6: G major warm open interval
        ['G4', 0.5], ['B4', 0.5], ['D5', 0.5], ['G5', 0.5],
        ['F#5', 1], ['D5', 1],
        // Bar 7: A sus -> A resolve
        ['E5', 0.5], ['F#5', 0.5], ['G5', 0.5], ['F#5', 0.5],
        ['E5', 1], ['C#5', 1],
        // Bar 8: Bright D major home arrival
        [['F#4', 'A4', 'D5'], 2], ['F#5', 1], ['D5', 1],
      ], 'upper'),
      // Lower Manual (LK): gentle rolling off-beat Electone chords
      ...voice([
        ['R', 0.5], [['D3', 'F#3', 'A3'], 0.5], ['R', 0.5], [['D3', 'F#3', 'A3'], 0.5],
        ['R', 0.5], [['D3', 'F#3', 'A3'], 0.5], ['R', 0.5], [['D3', 'F#3', 'A3'], 0.5],
        ['R', 0.5], [['D3', 'G3', 'B3'], 0.5], ['R', 0.5], [['D3', 'G3', 'B3'], 0.5],
        ['R', 0.5], [['D3', 'G3', 'B3'], 0.5], ['R', 0.5], [['D3', 'G3', 'B3'], 0.5],
        ['R', 0.5], [['C#3', 'E3', 'A3'], 0.5], ['R', 0.5], [['C#3', 'E3', 'A3'], 0.5],
        ['R', 0.5], [['C#3', 'E3', 'A3'], 0.5], ['R', 0.5], [['C#3', 'E3', 'A3'], 0.5],
        ['R', 0.5], [['D3', 'F#3', 'A3'], 0.5], ['R', 0.5], [['D3', 'F#3', 'A3'], 0.5],
        [['D3', 'F#3', 'A3'], 2],
        [['D3', 'F#3', 'B3'], 1], [['D3', 'F#3', 'B3'], 1], [['D3', 'F#3', 'B3'], 2],
        [['D3', 'G3', 'B3'], 1], [['D3', 'G3', 'B3'], 1], [['D3', 'G3', 'B3'], 2],
        [['E3', 'A3', 'C#4'], 1], [['E3', 'A3', 'C#4'], 1], [['E3', 'A3', 'C#4'], 2],
        [['D3', 'F#3', 'A3'], 2], [['D3', 'F#3', 'A3'], 2],
      ], 'lower'),
      // Pedalboard (PK): walking bouncy bass line
      ...voice([
        ['D2', 1], ['A2', 1], ['D2', 1], ['A2', 1],
        ['G2', 1], ['D3', 1], ['G2', 1], ['B2', 1],
        ['A2', 1], ['E2', 1], ['A2', 1], ['C#3', 1],
        ['D2', 1], ['A2', 1], ['D2', 2],
        ['B2', 2], ['F#2', 2],
        ['G2', 2], ['D2', 2],
        ['A2', 2], ['E2', 2],
        ['D2', 2], ['D2', 2],
      ], 'pedal'),
    ],
  },
  {
    id: 'minuet-in-g',
    title: 'Minuet in G Major',
    composer: 'Christian Petzold / J.S. Bach',
    difficulty: 'Beginner',
    keyFifths: 1, // F#
    mode: 'major',
    beatsPerMeasure: 3,
    beatType: 4,
    bpm: 112,
    skipAutoPedal: true,
    dynamics: [{ beat: 0, mark: 'mp' }, { beat: 12, mark: 'mf' }, { beat: 21, mark: 'p' }],
    notes: [
      ...voice([
        ['D5', 1], ['G4', 0.5], ['A4', 0.5], ['B4', 0.5], ['C5', 0.5],
        ['D5', 1], ['G4', 1], ['G4', 1],
        ['E5', 1], ['C5', 0.5], ['D5', 0.5], ['E5', 0.5], ['F#5', 0.5],
        ['G5', 1], ['G4', 1], ['G4', 1],
        ['C5', 1], ['D5', 0.5], ['C5', 0.5], ['B4', 0.5], ['A4', 0.5],
        ['B4', 1], ['C5', 0.5], ['B4', 0.5], ['A4', 0.5], ['G4', 0.5],
        ['F#4', 1], ['G4', 0.5], ['A4', 0.5], ['B4', 0.5], ['G4', 0.5],
        ['A4', 3],
      ], 'upper'),
      ...voice([
        [['G3', 'B3'], 2], ['A3', 1],
        ['B3', 3],
        ['C4', 3],
        ['B3', 3],
        ['A3', 3],
        ['G3', 3],
        ['D3', 1], ['B3', 1], ['G3', 1],
        ['D3', 1], ['D4', 0.5], ['C4', 0.5], ['B3', 0.5], ['A3', 0.5],
      ], 'lower'),
      ...voice([
        ['G2', 3], ['G2', 3], ['C3', 3], ['G2', 3],
        ['F#2', 3], ['G2', 3], ['D2', 3], ['D2', 3],
      ], 'pedal'),
    ],
  },
  {
    id: 'canon-in-d',
    title: 'Canon in D',
    composer: 'Johann Pachelbel',
    difficulty: 'Intermediate',
    keyFifths: 2, // F#, C#
    mode: 'major',
    beatsPerMeasure: 4,
    beatType: 4,
    bpm: 84,
    skipAutoPedal: true,
    dynamics: [{ beat: 0, mark: 'p' }, { beat: 16, mark: 'mf' }],
    hairpins: [{ startBeat: 12, endBeat: 16, type: 'cresc', from: 'p', to: 'mf' }],
    notes: [
      ...voice([
        ['F#5', 2], ['E5', 2],
        ['D5', 2], ['C#5', 2],
        ['B4', 2], ['A4', 2],
        ['B4', 2], ['C#5', 2],
        ['D5', 1], ['F#5', 1], ['A5', 1], ['G5', 0.5], ['F#5', 0.5],
        ['E5', 1], ['C#5', 1], ['E5', 1], ['A4', 1],
        ['B4', 1], ['D5', 1], ['F#5', 1], ['E5', 0.5], ['D5', 0.5],
        ['C#5', 1], ['A4', 1], ['E5', 2],
      ], 'upper'),
      ...voice([
        [['D3', 'F#3', 'A3'], 2], [['C#3', 'E3', 'A3'], 2],
        [['B2', 'D3', 'F#3'], 2], [['A2', 'C#3', 'F#3'], 2],
        [['B2', 'D3', 'G3'], 2], [['A2', 'D3', 'F#3'], 2],
        [['B2', 'D3', 'G3'], 2], [['C#3', 'E3', 'A3'], 2],
        [['D3', 'F#3', 'A3'], 2], [['C#3', 'E3', 'A3'], 2],
        [['B2', 'D3', 'F#3'], 2], [['A2', 'C#3', 'F#3'], 2],
        [['B2', 'D3', 'G3'], 2], [['A2', 'D3', 'F#3'], 2],
        [['B2', 'D3', 'G3'], 2], [['C#3', 'E3', 'A3'], 2],
      ], 'lower'),
      ...voice([
        ['D2', 2], ['A2', 2], ['B2', 2], ['F#2', 2],
        ['G2', 2], ['D2', 2], ['G2', 2], ['A2', 2],
        ['D2', 2], ['A2', 2], ['B2', 2], ['F#2', 2],
        ['G2', 2], ['D2', 2], ['G2', 2], ['A2', 2],
      ], 'pedal'),
    ],
  },
  {
    id: 'ode-to-joy-f',
    title: 'Ode to Joy (F Major)',
    composer: 'Ludwig van Beethoven',
    difficulty: 'Beginner',
    keyFifths: -1, // Bb
    mode: 'major',
    beatsPerMeasure: 4,
    beatType: 4,
    bpm: 108,
    skipAutoPedal: true,
    dynamics: [{ beat: 0, mark: 'mf' }, { beat: 16, mark: 'f' }],
    notes: [
      ...voice([
        ['A4', 1], ['A4', 1], ['Bb4', 1], ['C5', 1],
        ['C5', 1], ['Bb4', 1], ['A4', 1], ['G4', 1],
        ['F4', 1], ['F4', 1], ['G4', 1], ['A4', 1],
        ['A4', 1.5], ['G4', 0.5], ['G4', 2],
        ['A4', 1], ['A4', 1], ['Bb4', 1], ['C5', 1],
        ['C5', 1], ['Bb4', 1], ['A4', 1], ['G4', 1],
        ['F4', 1], ['F4', 1], ['G4', 1], ['A4', 1],
        ['G4', 1.5], ['F4', 0.5], ['F4', 2],
      ], 'upper'),
      ...voice([
        [['F3', 'A3', 'C4'], 2], [['E3', 'G3', 'C4'], 2],
        [['F3', 'A3', 'C4'], 2], [['E3', 'G3', 'C4'], 2],
        [['F3', 'A3', 'C4'], 2], [['E3', 'G3', 'C4'], 2],
        [['F3', 'A3', 'C4'], 1], [['F3', 'Bb3', 'D4'], 1], [['E3', 'G3', 'C4'], 2],
        [['F3', 'A3', 'C4'], 2], [['E3', 'G3', 'C4'], 2],
        [['F3', 'A3', 'C4'], 2], [['E3', 'G3', 'C4'], 2],
        [['F3', 'A3', 'C4'], 2], [['F3', 'Bb3', 'D4'], 2],
        [['E3', 'G3', 'C4'], 2], [['F3', 'A3', 'C4'], 2],
      ], 'lower'),
      ...voice([
        ['F2', 2], ['C2', 2], ['F2', 2], ['C2', 2],
        ['F2', 2], ['C2', 2], ['F2', 1], ['Bb2', 1], ['C2', 2],
        ['F2', 2], ['C2', 2], ['F2', 2], ['C2', 2],
        ['F2', 2], ['Bb2', 2], ['C2', 2], ['F2', 2],
      ], 'pedal'),
    ],
  },
  {
    id: 'moonlight-sonata',
    title: 'Moonlight Sonata (Opening)',
    composer: 'Ludwig van Beethoven',
    difficulty: 'Intermediate',
    keyFifths: 4, // C# minor (4 sharps)
    mode: 'minor',
    beatsPerMeasure: 4,
    beatType: 4,
    bpm: 64,
    skipAutoPedal: true,
    dynamics: [{ beat: 0, mark: 'pp' }, { beat: 8, mark: 'p' }, { beat: 14, mark: 'pp' }],
    hairpins: [{ startBeat: 10, endBeat: 14, type: 'dim', from: 'p', to: 'pp' }],
    notes: [
      ...voice([
        ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334], ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334],
        ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334], ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334],
        ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334], ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334],
        ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334], ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334],
        ['A3', 0.333], ['C#4', 0.333], ['E4', 0.334], ['A3', 0.333], ['C#4', 0.333], ['E4', 0.334],
        ['A3', 0.333], ['D4', 0.333], ['F#4', 0.334], ['A3', 0.333], ['D4', 0.333], ['F#4', 0.334],
        ['G#3', 0.333], ['C#4', 0.333], ['E4', 0.334], ['G#3', 0.333], ['C#4', 0.333], ['D#4', 0.334],
        ['F#3', 0.333], ['C#4', 0.333], ['D#4', 0.334], ['G#3', 0.333], ['B#3', 0.333], ['D#4', 0.334],
      ], 'upper'),
      ...voice([
        ['C#3', 4], ['B2', 4], ['A2', 2], ['F#2', 2], ['G#2', 4],
      ], 'lower'),
      ...voice([
        ['C#2', 4], ['B2', 4], ['A2', 2], ['F#2', 2], ['G#2', 4],
      ], 'pedal'),
    ],
  },
  {
    id: 'fur-elise',
    title: 'Für Elise (Theme)',
    composer: 'Ludwig van Beethoven',
    difficulty: 'Intermediate',
    keyFifths: 0,
    mode: 'minor',
    beatsPerMeasure: 3,
    beatType: 4,
    bpm: 116,
    skipAutoPedal: true,
    dynamics: [{ beat: 0, mark: 'p' }, { beat: 12, mark: 'mp' }, { beat: 21, mark: 'p' }],
    hairpins: [{ startBeat: 9, endBeat: 12, type: 'cresc', from: 'p', to: 'mp' }],
    notes: [
      ...voice([
        ['R', 2], ['E5', 0.5], ['D#5', 0.5],
        ['E5', 0.5], ['D#5', 0.5], ['E5', 0.5], ['B4', 0.5], ['D5', 0.5], ['C5', 0.5],
        ['A4', 1], ['R', 0.5], ['C4', 0.5], ['E4', 0.5], ['A4', 0.5],
        ['B4', 1], ['R', 0.5], ['E4', 0.5], ['G#4', 0.5], ['B4', 0.5],
        ['C5', 1], ['R', 0.5], ['E4', 0.5], ['E5', 0.5], ['D#5', 0.5],
        ['E5', 0.5], ['D#5', 0.5], ['E5', 0.5], ['B4', 0.5], ['D5', 0.5], ['C5', 0.5],
        ['A4', 1], ['R', 0.5], ['C4', 0.5], ['E4', 0.5], ['A4', 0.5],
        ['B4', 1], ['R', 0.5], ['E4', 0.5], ['C5', 0.5], ['B4', 0.5],
        ['A4', 2],
      ], 'upper'),
      ...voice([
        ['R', 3], ['R', 3],
        ['A3', 0.5], ['E3', 0.5], ['A3', 0.5], ['R', 1.5],
        ['E3', 0.5], ['G#3', 0.5], ['E3', 0.5], ['R', 1.5],
        ['A3', 0.5], ['E3', 0.5], ['A3', 0.5], ['R', 1.5],
        ['R', 3],
        ['A3', 0.5], ['E3', 0.5], ['A3', 0.5], ['R', 1.5],
        ['E3', 0.5], ['G#3', 0.5], ['E3', 0.5], ['R', 1.5],
        ['A3', 0.5], ['E3', 0.5], ['A3', 1],
      ], 'lower'),
      ...voice([
        ['R', 3], ['R', 3],
        ['A2', 3], ['E2', 3], ['A2', 3], ['R', 3],
        ['A2', 3], ['E2', 3], ['A2', 2],
      ], 'pedal'),
    ],
  },
  ...PUBLIC_DOMAIN_SONGS_RAW,
];

export const BUILTIN_SONGS = RAW_SONGS.map((s) => normalizeScore(s));
