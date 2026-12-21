/**
 * KeyFlow Music Theory & Key-Signature Memory Engine
 * Supports 3-tier Electone (Upper UK / Lower LK / Pedal PK) AND Grand Piano (RH / LH),
 * all 15 key signatures (-7 to +7 fifths), measure-level accidentals,
 * transposition, ergonomic fingering integration, and ABCDEFG export.
 */

import { assignScoreFingerings } from './fingering.js';

export const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
export const LETTER_TO_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
export const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

// Diatonic index = octave * 7 + LETTERS.indexOf(letter)
export const TREBLE_BOTTOM_LINE_DIATONIC = 30; // E4
export const BASS_BOTTOM_LINE_DIATONIC = 18;   // G2

export const KEY_SIGNATURES = [
  { fifths: 0, major: 'C Major', minor: 'A Minor', short: 'C / Am', tonic: 0 },
  { fifths: 1, major: 'G Major', minor: 'E Minor', short: 'G / Em (1♯)', tonic: 7 },
  { fifths: 2, major: 'D Major', minor: 'B Minor', short: 'D / Bm (2♯)', tonic: 2 },
  { fifths: 3, major: 'A Major', minor: 'F♯ Minor', short: 'A / F♯m (3♯)', tonic: 9 },
  { fifths: 4, major: 'E Major', minor: 'C♯ Minor', short: 'E / C♯m (4♯)', tonic: 4 },
  { fifths: 5, major: 'B Major', minor: 'G♯ Minor', short: 'B / G♯m (5♯)', tonic: 11 },
  { fifths: 6, major: 'F♯ Major', minor: 'D♯ Minor', short: 'F♯ / D♯m (6♯)', tonic: 6 },
  { fifths: 7, major: 'C♯ Major', minor: 'A♯ Minor', short: 'C♯ / A♯m (7♯)', tonic: 1 },
  { fifths: -1, major: 'F Major', minor: 'D Minor', short: 'F / Dm (1♭)', tonic: 5 },
  { fifths: -2, major: 'B♭ Major', minor: 'G Minor', short: 'B♭ / Gm (2♭)', tonic: 10 },
  { fifths: -3, major: 'E♭ Major', minor: 'C Minor', short: 'E♭ / Cm (3♭)', tonic: 3 },
  { fifths: -4, major: 'A♭ Major', minor: 'F Minor', short: 'A♭ / Fm (4♭)', tonic: 8 },
  { fifths: -5, major: 'D♭ Major', minor: 'B♭ Minor', short: 'D♭ / B♭m (5♭)', tonic: 1 },
  { fifths: -6, major: 'G♭ Major', minor: 'E♭ Minor', short: 'G♭ / E♭m (6♭)', tonic: 6 },
  { fifths: -7, major: 'C♭ Major', minor: 'A♭ Minor', short: 'C♭ / A♭m (7♭)', tonic: 11 },
];

export const KEY_SIG_BY_FIFTHS = new Map(KEY_SIGNATURES.map((k) => [k.fifths, k]));

export const TREBLE_SHARP_STEPS = [8, 5, 9, 6, 3, 7, 4];
export const TREBLE_FLAT_STEPS = [4, 7, 3, 6, 2, 5, 1];
export const BASS_SHARP_STEPS = [6, 3, 7, 4, 1, 5, 2];
export const BASS_FLAT_STEPS = [2, 5, 1, 4, 0, 3, -1];

const SOLFEGE_MAP = {
  C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si',
};

export function clampFifths(fifths) {
  const n = Math.round(Number(fifths) || 0);
  return Math.max(-7, Math.min(7, n));
}

export function getKeySignatureInfo(fifths, mode = 'major') {
  const f = clampFifths(fifths);
  const info = KEY_SIG_BY_FIFTHS.get(f) || KEY_SIGNATURES[0];
  const alterMap = getKeyAlterMap(f);
  const alteredLetters = f > 0
    ? SHARP_ORDER.slice(0, f).map((l) => `${l}♯`)
    : f < 0
      ? FLAT_ORDER.slice(0, -f).map((l) => `${l}♭`)
      : [];
  return {
    ...info,
    mode: mode === 'minor' ? 'minor' : 'major',
    displayName: mode === 'minor' ? info.minor : info.major,
    shortName: mode === 'minor' ? info.minor.replace(' Minor', 'm') : info.major.replace(' Major', ''),
    alterMap,
    alteredLetters,
    accidentalCount: Math.abs(f),
    accidentalType: f > 0 ? 'sharp' : f < 0 ? 'flat' : 'none',
  };
}

export function getKeyAlterMap(fifths) {
  const f = clampFifths(fifths);
  const map = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  if (f > 0) {
    for (let i = 0; i < f; i += 1) map[SHARP_ORDER[i]] = 1;
  } else if (f < 0) {
    for (let i = 0; i < -f; i += 1) map[FLAT_ORDER[i]] = -1;
  }
  return map;
}

export function alterToAscii(alter) {
  if (alter === 2) return '##';
  if (alter === 1) return '#';
  if (alter === -1) return 'b';
  if (alter === -2) return 'bb';
  return '';
}

export function alterToSymbol(alter) {
  if (alter === 2) return '𝄪';
  if (alter === 1) return '♯';
  if (alter === -1) return '♭';
  if (alter === -2) return '𝄫';
  return '';
}

export function pitchPartsToMidi(letter, alter, octave) {
  const base = LETTER_TO_SEMITONE[letter];
  if (base === undefined) return 60;
  return (octave + 1) * 12 + base + (alter || 0);
}

export function parsePitchString(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/♮/g, '');
  const m = cleaned.match(/^([A-Ga-g])(##|bb|#|b)?(-?\d)$/);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const accStr = m[2] || '';
  const alter = accStr === '##' ? 2 : accStr === '#' ? 1 : accStr === 'bb' ? -2 : accStr === 'b' ? -1 : 0;
  const octave = Number.parseInt(m[3], 10);
  const midi = pitchPartsToMidi(letter, alter, octave);
  if (midi < 21 || midi > 108) return null;
  return {
    letter,
    alter,
    octave,
    midi,
    pitch: `${letter}${alterToAscii(alter)}${octave}`,
    display: `${letter}${alterToSymbol(alter)}${octave}`,
  };
}

export function midiToSpelledNote(midi, fifths = 0) {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  const f = clampFifths(fifths);
  const alterMap = getKeyAlterMap(f);
  const pc = ((clamped % 12) + 12) % 12;

  for (const letter of LETTERS) {
    const keyAlter = alterMap[letter];
    const keyPc = ((LETTER_TO_SEMITONE[letter] + keyAlter) % 12 + 12) % 12;
    if (keyPc === pc) {
      const octave = Math.round((clamped - LETTER_TO_SEMITONE[letter] - keyAlter) / 12) - 1;
      return {
        letter,
        alter: keyAlter,
        octave,
        midi: clamped,
        pitch: `${letter}${alterToAscii(keyAlter)}${octave}`,
        display: `${letter}${alterToSymbol(keyAlter)}${octave}`,
        fromKeySig: keyAlter !== 0,
      };
    }
  }

  const sharpTable = [
    ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0],
    ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
  ];
  const flatTable = [
    ['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0],
    ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0],
  ];
  const [letter, alter] = f < 0 ? flatTable[pc] : sharpTable[pc];
  const octave = Math.floor(clamped / 12) - 1;
  return {
    letter,
    alter,
    octave,
    midi: clamped,
    pitch: `${letter}${alterToAscii(alter)}${octave}`,
    display: `${letter}${alterToSymbol(alter)}${octave}`,
    fromKeySig: false,
  };
}

export function resolveStaffStep(stepAboveBottomLine, clef, fifths, explicitAccidental = null, measureAccMap = null) {
  const baseDiatonic = clef === 'bass' || clef === 'pedal' ? BASS_BOTTOM_LINE_DIATONIC : TREBLE_BOTTOM_LINE_DIATONIC;
  const diatonicIndex = baseDiatonic + Math.round(stepAboveBottomLine);
  const octave = Math.floor(diatonicIndex / 7);
  const letterIdx = ((diatonicIndex % 7) + 7) % 7;
  const letter = LETTERS[letterIdx];

  const keyAlterMap = getKeyAlterMap(fifths);
  const keyAlter = keyAlterMap[letter] || 0;
  const mapKey = `${letter}${octave}`;

  let alter = keyAlter;
  let accidentalSource = keyAlter !== 0 ? 'key-sig' : 'natural';

  if (explicitAccidental !== null && explicitAccidental !== undefined) {
    alter = explicitAccidental;
    accidentalSource = 'accidental';
    if (measureAccMap) measureAccMap.set(mapKey, alter);
  } else if (measureAccMap && measureAccMap.has(mapKey)) {
    alter = measureAccMap.get(mapKey);
    accidentalSource = alter === keyAlter ? (keyAlter !== 0 ? 'key-sig' : 'natural') : 'measure-carry';
  }

  const midi = Math.max(21, Math.min(108, pitchPartsToMidi(letter, alter, octave)));
  return {
    letter,
    alter,
    octave,
    midi,
    pitch: `${letter}${alterToAscii(alter)}${octave}`,
    display: `${letter}${alterToSymbol(alter)}${octave}`,
    diatonicIndex,
    accidentalSource,
  };
}

export function noteToDiatonicIndex(letter, octave) {
  const idx = LETTERS.indexOf(letter.toUpperCase());
  return octave * 7 + (idx >= 0 ? idx : 0);
}

export function formatNoteLabel(note, { showOctave = true, notationStyle = 'letter' } = {}) {
  const letter = note.letter || 'C';
  const sym = alterToSymbol(note.alter || 0);
  if (notationStyle === 'solfege') {
    const sol = SOLFEGE_MAP[letter] || letter;
    return showOctave ? `${sol}${sym}${note.octave}` : `${sol}${sym}`;
  }
  return showOctave ? `${letter}${sym}${note.octave}` : `${letter}${sym}`;
}

export function isBlackKey(midi) {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function normalizeTier(rawTier, rawHand, midi) {
  const t = String(rawTier || rawHand || '').toLowerCase();
  if (t === 'pedal' || t === 'pk' || t === 'ped' || t === 'foot') return 'pedal';
  if (t === 'lower' || t === 'lk' || t === 'left' || t === 'lh' || t === 'bass') return 'lower';
  if (t === 'upper' || t === 'uk' || t === 'right' || t === 'rh' || t === 'treble') return 'upper';
  return midi < 60 ? 'lower' : 'upper';
}

/**
 * Generates a tasteful Electone Pedalboard bass line if a score has no explicit pedal notes.
 */
function synthesizePedalPart(notes, beatsPerMeasure) {
  const hasPedal = notes.some((n) => n.tier === 'pedal');
  if (hasPedal) return notes;

  // Prefer true bass notes (below middle C); ignore treble-clef LH passages (e.g. Pulse Bars 43-44 E5)
  const bassCandidates = notes.filter((n) => n.tier === 'lower' && n.midi < 60);
  if (!bassCandidates.length) return notes;

  const extra = [];
  const seenBeats = new Set();
  const sorted = [...bassCandidates].sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);

  // Build ordered harmonic anchor list so pedal never drones across rests or next chords
  const rawAnchors = [];
  for (const n of sorted) {
    const beatInBar = n.startBeat % beatsPerMeasure;
    const isStrongBeat = Math.abs(beatInBar) < 0.05 || (beatsPerMeasure === 4 && Math.abs(beatInBar - 2) < 0.05);
    const bucket = Math.round(n.startBeat * 2);
    if (!isStrongBeat || seenBeats.has(bucket)) continue;
    seenBeats.add(bucket);
    rawAnchors.push(n);
  }

  for (let i = 0; i < rawAnchors.length; i += 1) {
    const n = rawAnchors[i];
    const barEnd = (Math.floor((n.startBeat + 0.0001) / beatsPerMeasure) + 1) * beatsPerMeasure;
    const nextStart = i + 1 < rawAnchors.length ? rawAnchors[i + 1].startBeat : barEnd;

    // Check if the bass bar actually sustains or just plays a short accented snap (e.g. Pulse Bar 49)
    const barNotes = sorted.filter((x) => x.startBeat >= n.startBeat - 0.05 && x.startBeat < Math.min(barEnd, nextStart));
    const maxSpanInWindow = barNotes.reduce(
      (mx, x) => Math.max(mx, (x.startBeat - n.startBeat) + x.durationBeats),
      n.durationBeats
    );
    const targetDur = beatsPerMeasure === 3 ? 3 : 2;
    const dur = Math.max(0.25, Math.min(targetDur, barEnd - n.startBeat, nextStart - n.startBeat, Math.max(0.5, maxSpanInWindow)));

    // Transpose into authentic Electone 20-key pedalboard range C2 (36) .. G3 (55)
    let pMidi = n.midi;
    while (pMidi > 55) pMidi -= 12;
    while (pMidi < 36) pMidi += 12;

    extra.push({
      letter: n.letter,
      alter: n.alter,
      octave: Math.floor(pMidi / 12) - 1,
      midi: pMidi,
      pitch: `${n.letter}${alterToAscii(n.alter)}${Math.floor(pMidi / 12) - 1}`,
      startBeat: n.startBeat,
      durationBeats: Math.round(dur * 1000) / 1000,
      tier: 'pedal',
      autoGeneratedPedal: true,
    });
  }

  return [...notes, ...extra];
}

export function normalizeScore(rawScore) {
  const keyFifths = clampFifths(rawScore.keyFifths ?? 0);
  const mode = rawScore.mode === 'minor' ? 'minor' : 'major';
  const beatsPerMeasure = Math.max(1, Math.min(12, Number(rawScore.beatsPerMeasure) || 4));
  const beatType = [2, 4, 8].includes(Number(rawScore.beatType)) ? Number(rawScore.beatType) : 4;
  const bpm = Math.max(30, Math.min(240, Number(rawScore.bpm) || 100));
  const keyAlterMap = getKeyAlterMap(keyFifths);

  let normalizedNotes = [];
  const rawList = Array.isArray(rawScore.notes) ? rawScore.notes : [];

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    let parsed = null;
    if (typeof item.pitch === 'string') {
      parsed = parsePitchString(item.pitch);
    } else if (typeof item.midi === 'number') {
      parsed = midiToSpelledNote(item.midi, keyFifths);
    }
    if (!parsed) continue;

    const startBeat = Math.max(0, Number(item.startBeat) || 0);
    const durationBeats = Math.max(0.125, Math.min(16, Number(item.durationBeats) || 1));
    const tier = normalizeTier(item.tier, item.hand, parsed.midi);
    const measureIndex = Math.floor((startBeat + 0.0001) / beatsPerMeasure);

    normalizedNotes.push({
      id: item.id || `n-${i}-${tier}-${parsed.midi}-${Math.round(startBeat * 100)}`,
      letter: parsed.letter,
      alter: parsed.alter,
      octave: parsed.octave,
      midi: parsed.midi,
      pitch: parsed.pitch,
      display: parsed.display,
      diatonicIndex: noteToDiatonicIndex(parsed.letter, parsed.octave),
      startBeat: Math.round(startBeat * 1000) / 1000,
      durationBeats: Math.round(durationBeats * 1000) / 1000,
      tier,
      hand: tier === 'upper' ? 'right' : 'left',
      measureIndex,
      fromKeySig: parsed.alter !== 0 && keyAlterMap[parsed.letter] === parsed.alter,
      writtenAccidental: null,
      finger: null,
      handAnchorMidi: parsed.midi,
      pedalPart: null,
    });
  }

  // Auto-generate tasteful Pedalboard part when imported scores only have Upper/Lower
  if (!rawScore.skipAutoPedal && normalizedNotes.length > 0 && !normalizedNotes.some((n) => n.tier === 'pedal')) {
    const withPedal = synthesizePedalPart(normalizedNotes, beatsPerMeasure);
    normalizedNotes = withPedal.map((item, i) => {
      if (item.id) return item;
      const p = parsePitchString(item.pitch) || midiToSpelledNote(item.midi, keyFifths);
      return {
        id: `ped-${i}-${p.midi}-${Math.round(item.startBeat * 100)}`,
        letter: p.letter,
        alter: p.alter,
        octave: p.octave,
        midi: p.midi,
        pitch: p.pitch,
        display: p.display,
        diatonicIndex: noteToDiatonicIndex(p.letter, p.octave),
        startBeat: Math.round(item.startBeat * 1000) / 1000,
        durationBeats: Math.round(item.durationBeats * 1000) / 1000,
        tier: 'pedal',
        hand: 'left',
        measureIndex: Math.floor((item.startBeat + 0.0001) / beatsPerMeasure),
        fromKeySig: p.alter !== 0 && keyAlterMap[p.letter] === p.alter,
        writtenAccidental: null,
        finger: null,
        handAnchorMidi: p.midi,
        pedalPart: null,
      };
    });
  }

  normalizedNotes.sort((a, b) => a.startBeat - b.startBeat || (a.tier === b.tier ? a.midi - b.midi : a.tier.localeCompare(b.tier)));

  const measureState = new Map();
  for (const n of normalizedNotes) {
    const k = `${n.measureIndex}:${n.tier}:${n.letter}${n.octave}`;
    const expected = measureState.has(k) ? measureState.get(k) : (keyAlterMap[n.letter] || 0);
    if (n.alter !== expected) {
      n.writtenAccidental = n.alter;
      measureState.set(k, n.alter);
      n.fromKeySig = false;
    } else if (n.alter !== 0 && keyAlterMap[n.letter] === n.alter && !measureState.has(k)) {
      n.fromKeySig = true;
    }
  }

  // Assign ergonomic fingerings (1-5) and Electone pedal footing (toe/heel)
  assignScoreFingerings(normalizedNotes);

  const totalBeats = normalizedNotes.reduce((max, n) => Math.max(max, n.startBeat + n.durationBeats), beatsPerMeasure);
  const totalMeasures = Math.max(1, Math.ceil((totalBeats - 0.0001) / beatsPerMeasure));

  const dsAlCoda = rawScore.dsAlCoda && typeof rawScore.dsAlCoda === 'object'
    ? {
        segnoMeasure: Math.max(0, Math.min(totalMeasures - 1, Number(rawScore.dsAlCoda.segnoMeasure) || 0)),
        toCodaMeasure: Math.max(0, Math.min(totalMeasures - 1, Number(rawScore.dsAlCoda.toCodaMeasure) || 0)),
        dsMeasure: Math.max(0, Math.min(totalMeasures - 1, Number(rawScore.dsAlCoda.dsMeasure) || 0)),
        codaMeasure: Math.max(0, Math.min(totalMeasures - 1, Number(rawScore.dsAlCoda.codaMeasure) || 0)),
      }
    : null;

  const dynamics = Array.isArray(rawScore.dynamics)
    ? rawScore.dynamics
        .filter((d) => d && typeof d.mark === 'string' && Number.isFinite(Number(d.beat)))
        .map((d) => ({ beat: Number(d.beat), mark: String(d.mark).toLowerCase() }))
        .sort((a, b) => a.beat - b.beat)
    : [];
  const hairpins = Array.isArray(rawScore.hairpins)
    ? rawScore.hairpins
        .filter((h) => h && Number.isFinite(Number(h.startBeat)) && Number.isFinite(Number(h.endBeat)))
        .map((h) => ({
          startBeat: Number(h.startBeat),
          endBeat: Number(h.endBeat),
          type: h.type === 'dim' ? 'dim' : 'cresc',
          from: h.from,
          to: h.to,
          text: typeof h.text === 'string' ? h.text : undefined,
        }))
        .sort((a, b) => a.startBeat - b.startBeat)
    : [];
  const accents = Array.isArray(rawScore.accents)
    ? rawScore.accents
        .filter((a) => a && Number.isFinite(Number(a.beat)))
        .map((a) => ({ beat: Number(a.beat), tier: a.tier || 'all' }))
    : [];

  return {
    id: rawScore.id || `score-${Date.now()}`,
    title: String(rawScore.title || 'Untitled Piece').slice(0, 120),
    composer: String(rawScore.composer || '').slice(0, 80),
    note: String(rawScore.note || '').slice(0, 180),
    difficulty: rawScore.difficulty || 'Intermediate',
    keyFifths,
    mode,
    beatsPerMeasure,
    beatType,
    bpm,
    totalBeats,
    totalMeasures,
    dsAlCoda,
    dynamics,
    hairpins,
    accents,
    notes: normalizedNotes,
  };
}

export function changeScoreKeySignature(score, newFifths, transformMode = 'resign') {
  const targetFifths = clampFifths(newFifths);
  const oldInfo = getKeySignatureInfo(score.keyFifths, score.mode);
  const newInfo = getKeySignatureInfo(targetFifths, score.mode);
  const newAlterMap = getKeyAlterMap(targetFifths);

  let semitoneDelta = (newInfo.tonic - oldInfo.tonic + 12) % 12;
  if (semitoneDelta > 6) semitoneDelta -= 12;

  const updatedNotes = score.notes.map((n) => {
    if (transformMode === 'transpose') {
      const shiftedMidi = Math.max(21, Math.min(108, n.midi + semitoneDelta));
      const spelled = midiToSpelledNote(shiftedMidi, targetFifths);
      return { ...n, pitch: spelled.pitch, midi: spelled.midi, tier: n.tier };
    }
    const alter = newAlterMap[n.letter] || 0;
    const midi = Math.max(21, Math.min(108, pitchPartsToMidi(n.letter, alter, n.octave)));
    return {
      ...n,
      pitch: `${n.letter}${alterToAscii(alter)}${n.octave}`,
      midi,
      tier: n.tier,
    };
  });

  return normalizeScore({
    ...score,
    keyFifths: targetFifths,
    notes: updatedNotes,
  });
}

export function exportScoreAsText(score, options = {}) {
  const keyInfo = getKeySignatureInfo(score.keyFifths, score.mode);
  const isElectone = options.instrument !== 'piano';
  const lines = [
    `${score.title}${score.composer ? ` — ${score.composer}` : ''}`,
    `Key Signature: ${keyInfo.displayName} (${keyInfo.alteredLetters.length ? keyInfo.alteredLetters.join(', ') : 'No sharps or flats'})`,
    `Time: ${score.beatsPerMeasure}/${score.beatType} | Tempo: ${score.bpm} BPM | Instrument: ${isElectone ? 'Electone (UK/LK/PK)' : 'Piano (RH/LH)'}`,
    '',
  ];

  for (let m = 0; m < score.totalMeasures; m += 1) {
    const mNotes = score.notes.filter((n) => n.measureIndex === m);
    if (!mNotes.length) continue;
    lines.push(`Bar ${m + 1}:`);
    if (isElectone) {
      const uk = groupSimultaneous(mNotes.filter((n) => n.tier === 'upper'), options);
      const lk = groupSimultaneous(mNotes.filter((n) => n.tier === 'lower'), options);
      const pk = groupSimultaneous(mNotes.filter((n) => n.tier === 'pedal'), options);
      if (uk.length) lines.push(`  UK: ${uk.join('  ')}`);
      if (lk.length) lines.push(`  LK: ${lk.join('  ')}`);
      if (pk.length) lines.push(`  PK: ${pk.join('  ')}`);
    } else {
      const rh = groupSimultaneous(mNotes.filter((n) => n.tier === 'upper'), options);
      const lh = groupSimultaneous(mNotes.filter((n) => n.tier === 'lower'), options);
      if (rh.length) lines.push(`  RH: ${rh.join('  ')}`);
      if (lh.length) lines.push(`  LH: ${lh.join('  ')}`);
    }
  }
  return lines.join('\n');
}

function groupSimultaneous(notes, options) {
  const groups = [];
  for (const n of notes) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.startBeat - n.startBeat) < 0.03) {
      last.items.push(formatNoteLabel(n, options));
    } else {
      groups.push({ startBeat: n.startBeat, items: [formatNoteLabel(n, options)] });
    }
  }
  return groups.map((g) => (g.items.length > 1 ? `[${g.items.join('+')}]` : g.items[0]));
}
