/**
 * Ergonomic Piano & Electone Fingering / Footing Assignment Engine
 * Assigns realistic finger numbers (1=Thumb, 2=Index, 3=Middle, 4=Ring, 5=Pinky)
 * for Upper (RH) and Lower (LH) manuals, plus Left-Foot Toe/Heel for Electone Pedalboard.
 * Also computes stable hand-anchor MIDI positions so animated hands glide smoothly.
 */

import { isBlackKey } from './musicTheory.js';

const SUPER_DIGITS = { 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵' };

export function fingerToSuperscript(finger) {
  if (typeof finger === 'number') return SUPER_DIGITS[finger] || '';
  if (finger === 'toe') return 'ˆ';
  if (finger === 'heel') return 'ₒ';
  return '';
}

/**
 * Normalizes and assigns fingerings + pedal footing in-place across all notes of a score.
 */
export function assignScoreFingerings(notes) {
  const byTier = { upper: [], lower: [], pedal: [] };
  for (const n of notes) {
    if (n.tier === 'pedal') byTier.pedal.push(n);
    else if (n.tier === 'lower') byTier.lower.push(n);
    else byTier.upper.push(n);
  }

  assignManualFingering(byTier.upper, 'right');
  assignManualFingering(byTier.lower, 'left');
  assignPedalFooting(byTier.pedal);

  return notes;
}

function groupByBeat(notes, tol = 0.04) {
  const sorted = [...notes].sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
  const groups = [];
  for (const n of sorted) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.startBeat - n.startBeat) <= tol) {
      last.notes.push(n);
    } else {
      groups.push({ startBeat: n.startBeat, notes: [n] });
    }
  }
  return groups;
}

function assignManualFingering(tierNotes, hand) {
  if (!tierNotes.length) return;
  const groups = groupByBeat(tierNotes);

  // Track previous hand anchor (the MIDI key roughly under the middle finger #3)
  let prevAnchor = null;
  let prevFinger = null;
  let prevMidi = null;

  for (let gi = 0; gi < groups.length; gi += 1) {
    const group = groups[gi];
    const chord = group.notes.sort((a, b) => a.midi - b.midi);
    const nextGroup = groups[gi + 1];

    if (chord.length >= 2) {
      // Chord fingering: distribute fingers cleanly across the chord span
      const fingers = chooseChordFingers(chord, hand);
      chord.forEach((n, idx) => {
        n.finger = fingers[idx];
      });
      const lo = chord[0].midi;
      const hi = chord[chord.length - 1].midi;
      const anchor = (lo + hi) / 2;
      chord.forEach((n) => {
        n.handAnchorMidi = anchor;
      });
      prevAnchor = anchor;
      prevFinger = fingers[Math.floor(fingers.length / 2)];
      prevMidi = chord[Math.floor(chord.length / 2)].midi;
      continue;
    }

    // Single melodic note
    const note = chord[0];
    const midi = note.midi;
    const black = isBlackKey(midi);
    const nextMidi = nextGroup ? nextGroup.notes[0].midi : null;

    let finger = 3;

    if (prevMidi === null) {
      // Initial hand placement based on upcoming contour
      if (nextMidi !== null) {
        const dir = nextMidi - midi;
        if (hand === 'right') {
          finger = dir > 5 ? 1 : dir > 2 ? 2 : dir < -5 ? 5 : dir < -2 ? 4 : black ? 2 : 3;
        } else {
          finger = dir > 5 ? 5 : dir > 2 ? 4 : dir < -5 ? 1 : dir < -2 ? 2 : black ? 3 : 2;
        }
      } else {
        finger = black ? 2 : hand === 'right' ? 1 : 3;
      }
    } else if (midi === prevMidi) {
      finger = prevFinger;
    } else {
      const interval = midi - prevMidi; // positive = ascending pitch
      const absInt = Math.abs(interval);

      // Estimate ideal finger assuming fixed 5-finger position anchored at prevAnchor
      const semitonesFromAnchor = midi - (prevAnchor ?? prevMidi);
      const roughOffset = Math.round(semitonesFromAnchor / 1.85);
      let candidate = hand === 'right' ? 3 + roughOffset : 3 - roughOffset;

      // Smooth step-wise scale motion & thumb-under
      if (absInt <= 2) {
        if (hand === 'right') {
          if (interval > 0) {
            if (prevFinger < 5) {
              candidate = prevFinger + 1;
              // Avoid awkward thumb-to-black or pinky-on-black if climbing further
              if (candidate === 4 && black && nextMidi !== null && nextMidi > midi) candidate = 3;
              if (candidate === 5 && nextMidi !== null && nextMidi > midi) candidate = 1; // thumb under!
            } else {
              candidate = black ? 2 : 1;
            }
          } else {
            if (prevFinger > 1) {
              candidate = prevFinger - 1;
              if (candidate === 1 && black && nextMidi !== null && nextMidi < midi) candidate = 3;
            } else {
              candidate = nextMidi !== null && nextMidi < midi ? 3 : 2;
            }
          }
        } else {
          // Left hand mirrors right hand
          if (interval > 0) {
            if (prevFinger > 1) {
              candidate = prevFinger - 1;
              if (candidate === 1 && black && nextMidi !== null && nextMidi > midi) candidate = 3;
            } else {
              candidate = nextMidi !== null && nextMidi > midi ? 3 : 2;
            }
          } else {
            if (prevFinger < 5) {
              candidate = prevFinger + 1;
              if (candidate === 5 && nextMidi !== null && nextMidi < midi) candidate = 1;
            } else {
              candidate = black ? 2 : 1;
            }
          }
        }
      } else if (absInt >= 10) {
        // Octave jump: thumb <-> pinky
        if (hand === 'right') {
          candidate = interval > 0 ? 5 : 1;
        } else {
          candidate = interval > 0 ? 1 : 5;
        }
      } else if (candidate < 1 || candidate > 5) {
        // Re-center gracefully on a leap outside current hand span
        if (hand === 'right') {
          candidate = interval > 0 ? (black ? 3 : 4) : (black ? 2 : 1);
        } else {
          candidate = interval > 0 ? (black ? 2 : 1) : (black ? 3 : 4);
        }
      }

      // Soft preference: avoid thumb on black keys unless forced by leap
      if (candidate === 1 && black && absInt <= 5 && prevFinger !== 2) {
        candidate = 2;
      }

      finger = Math.max(1, Math.min(5, candidate));
    }

    // Compute natural hand center MIDI where middle finger (#3) sits when `finger` plays `midi`
    const offsetSemis = hand === 'right' ? (3 - finger) * 1.9 : (finger - 3) * 1.9;
    const targetAnchor = midi + offsetSemis;
    // Gently stabilize anchor if hand barely needs to shift
    const anchor = prevAnchor !== null && Math.abs(targetAnchor - prevAnchor) < 1.3
      ? prevAnchor
      : targetAnchor;

    note.finger = finger;
    note.handAnchorMidi = anchor;
    prevAnchor = anchor;
    prevFinger = finger;
    prevMidi = midi;
  }
}

function chooseChordFingers(chord, hand) {
  const count = chord.length;
  const span = chord[count - 1].midi - chord[0].midi;

  if (count === 2) {
    if (hand === 'right') {
      if (span <= 2) return [1, 2];
      if (span <= 4) return [1, 3];
      if (span <= 6) return [1, 4];
      return [1, 5];
    }
    if (span <= 2) return [2, 1];
    if (span <= 4) return [3, 1];
    if (span <= 6) return [4, 1];
    return [5, 1];
  }

  if (count === 3) {
    if (hand === 'right') {
      if (span >= 8) return [1, 2, 5];
      return [1, 3, 5];
    }
    if (span >= 8) return [5, 2, 1];
    return [5, 3, 1];
  }

  if (count === 4) {
    return hand === 'right' ? [1, 2, 3, 5] : [5, 3, 2, 1];
  }

  // 5+ notes: spread 1..5 cleanly
  return chord.map((_, i) => {
    const t = i / Math.max(1, count - 1);
    return hand === 'right'
      ? Math.max(1, Math.min(5, Math.round(1 + t * 4)))
      : Math.max(1, Math.min(5, Math.round(5 - t * 4)));
  });
}

function assignPedalFooting(pedalNotes) {
  if (!pedalNotes.length) return;
  const sorted = [...pedalNotes].sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
  let prev = null;
  for (const n of sorted) {
    // Classic Electone rule: left foot plays bass pedals; alternate toe/heel on quick stepwise moves
    let part = 'toe';
    if (prev && n.startBeat - prev.startBeat <= 0.75 && Math.abs(n.midi - prev.midi) <= 2 && prev.pedalPart === 'toe') {
      part = 'heel';
    }
    n.finger = part; // 'toe' or 'heel'
    n.pedalPart = part;
    n.handAnchorMidi = n.midi;
    prev = n;
  }
}
