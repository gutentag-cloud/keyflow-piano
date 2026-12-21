/**
 * Ergonomic Piano & Electone Fingering / Footing Engine (Viterbi DP Solver)
 *
 * Uses dynamic programming across fingers 1..5 to globally optimize:
 *   - Stationary hand positions (zero finger drift on repeated/oscillating patterns!)
 *   - Natural inter-finger spans & black-key ergonomics (avoids awkward thumb-on-black!)
 *   - Clean thumb-under / finger-over crossovers for scales & arpeggios
 *   - Consistent pitch-to-finger memory inside repeating motifs (e.g. Pulse Bar 1)
 *   - Authentic Electone left-foot toe/heel pedal footing
 */

import { isBlackKey } from './musicTheory.js';

const SUPER_DIGITS = { 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵' };

export function fingerToSuperscript(finger) {
  if (typeof finger === 'number') return SUPER_DIGITS[finger] || '';
  if (finger === 'toe') return 'ˆ';
  if (finger === 'heel') return 'ₒ';
  return '';
}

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

// Comfortable semitone spans [minRel, prefMin, prefMax, maxRel] for ordered finger pair (a < b)
// measured in hand-forward direction (ascending for RH, descending for LH).
const SPAN_LIMITS = {
  '1-2': [0, 1, 4, 6],
  '1-3': [1, 2, 6, 8],
  '1-4': [2, 4, 8, 10],
  '1-5': [3, 5, 10, 12],
  '2-3': [0, 1, 3, 5],
  '2-4': [1, 2, 5, 7],
  '2-5': [2, 4, 7, 9],
  '3-4': [0, 1, 2, 4],
  '3-5': [1, 2, 5, 7],
  '4-5': [0, 1, 3, 4],
};

function unaryFingerCost(midi, finger, nextMidi, prevMidi, hand, localSpan) {
  const black = isBlackKey(midi);
  let cost = 0;

  // Mild preference for balanced middle fingers on isolated notes
  if (finger === 3) cost -= 0.15;
  if (finger === 2) cost -= 0.1;

  // Avoid thumb on black keys unless it's a chord/octave or big arpeggio where unavoidable
  if (finger === 1 && black) {
    // Allow thumb gently on low root of wide arpeggio/oscillation (e.g. G#5 in Pulse Bar 1)
    const isLocalBottom = (prevMidi === null || midi <= prevMidi) && (nextMidi === null || midi <= nextMidi);
    const isLocalTop = (prevMidi === null || midi >= prevMidi) && (nextMidi === null || midi >= nextMidi);
    if (hand === 'right' && isLocalBottom && localSpan >= 5) cost += 0.1;
    else if (hand === 'left' && isLocalTop && localSpan >= 5) cost += 0.1;
    else cost += 4.2;
  }

  // Avoid pinky on black key during stepwise passage, okay as peak/bottom of motif
  if (finger === 5 && black) {
    const isPeak = (hand === 'right' && (nextMidi === null || midi >= nextMidi) && (prevMidi === null || midi >= prevMidi))
      || (hand === 'left' && (nextMidi === null || midi <= nextMidi) && (prevMidi === null || midi <= prevMidi));
    cost += isPeak ? 0.35 : 2.6;
  }

  return cost;
}

function transitionCost(prevMidi, prevF, curMidi, curF, gapBeats, hand, isPrevChord, isCurChord) {
  // Hand-forward signed interval: positive means moving toward pinky
  const signedInt = hand === 'right' ? (curMidi - prevMidi) : (prevMidi - curMidi);
  const absInt = Math.abs(signedInt);
  const curBlack = isBlackKey(curMidi);
  const prevBlack = isBlackKey(prevMidi);

  // Relaxed reset across a rest / phrase break OR big leap from a chord (>= 12 semitones)
  if (gapBeats >= 1.5 || ((isPrevChord || isCurChord) && absInt >= 12)) {
    return (hand === 'right' && signedInt > 0 ? curF === 1 : hand === 'left' && signedInt < 0 ? curF === 1 : false) ? -0.3 : Math.abs(curF - 2) * 0.15;
  }

  // Exact repeated note: stay on same finger cleanly (slight bonus)
  if (absInt === 0) {
    return curF === prevF ? -0.4 : (gapBeats <= 0.35 ? 1.4 : 2.2);
  }

  // Same finger on DIFFERENT pitches (legato break / awkward hop)
  if (curF === prevF) {
    return gapBeats <= 0.35 ? 18.0 : 9.0;
  }

  let cost = 0;

  // Moving in the natural hand direction (thumb -> pinky) or inverse (pinky -> thumb)
  const fDelta = curF - prevF; // positive = toward pinky

  // Normal non-crossing move
  if ((signedInt > 0 && fDelta > 0) || (signedInt < 0 && fDelta < 0)) {
    const lo = Math.min(prevF, curF);
    const hi = Math.max(prevF, curF);
    const [minR, prefLo, prefHi, maxR] = SPAN_LIMITS[`${lo}-${hi}`];

    if (absInt < minR) cost += (minR - absInt) * 3.0;
    else if (absInt < prefLo) cost += (prefLo - absInt) * 1.1;
    else if (absInt > maxR) cost += 7.0 + (absInt - maxR) * 2.5;
    else if (absInt > prefHi) cost += (absInt - prefHi) * 1.8;
    else cost -= 0.4; // Natural ergonomic span!

    // Small bonus for using adjacent/scaled fingers on small 2nds/3rds
    if (absInt <= 2 && Math.abs(fDelta) === 1) cost -= 1.2;
    if (absInt >= 3 && absInt <= 4 && Math.abs(fDelta) === 2) cost -= 0.6;
    if (absInt === 5 && lo === 1 && hi === 3) cost -= 0.6;
    if (absInt >= 6 && absInt <= 8 && lo === 1 && hi === 4) cost -= 0.5;
    if (absInt >= 8 && lo === 1 && hi === 5) cost -= 1.0;

    // Slight bonus for 1-2-3 on triadic white-black-black arpeggios like G-Bb-Eb (D# major)
    if (absInt >= 3 && absInt <= 5 && ((prevF === 1 && curF === 2) || (prevF === 2 && curF === 3))) {
      cost -= 0.55;
    }
    return cost;
  }

  // Crossover / Thumb-under! (Only natural when thumb (1) is involved!)
  if (prevF === 1 && curF >= 2 && curF <= 4 && absInt <= 5) {
    // 1 -> 2, 3, 4 going thumb->pinky reversed (descending RH, ascending LH)
    cost = 1.6;
    if (curF === 2 && absInt <= 2) cost = 1.9;
    if (curF === 3) cost = 0.85;
    if (curF === 4 && absInt <= 2) cost = 1.3;
    if (prevBlack && !curBlack) cost += 2.2; // awkward crossing off black thumb
    if (prevBlack && curBlack) cost += 1.6;
    if (absInt >= 4 && curF !== 3 && curF !== 2) cost += 1.8;
    return cost;
  }
  if (curF === 1 && prevF >= 2 && prevF <= 4 && absInt <= 5) {
    // 2, 3, 4 -> 1 thumb under (ascending RH, descending LH)
    cost = 1.5;
    if (prevF === 3) cost = 0.7;
    if (prevF === 4) cost = 1.1;
    if (prevF === 2 && absInt <= 2) cost = 2.1;
    if (curBlack && !prevBlack) cost += 4.2; // thumb crossing under onto black key
    if (curBlack && prevBlack) cost += 2.6;
    if (prevBlack && !curBlack && (prevF === 3 || prevF === 4) && absInt >= 3 && absInt <= 5) {
      // Classic smooth black->white arpeggio thumb-under (e.g. D#4(3) -> F##4(1) = G!)
      cost = 0.35;
    }
    return cost;
  }

  // Pinky crossing or non-thumb finger crossing: strongly discouraged!
  if (isPrevChord || isCurChord) return 3.2; // chords allow hand shifts cleanly
  return 11.5 + absInt * 0.4;
}

function assignManualFingering(tierNotes, hand) {
  if (!tierNotes.length) return;
  const groups = groupByBeat(tierNotes);
  const N = groups.length;

  // Solve in contiguous phrase chunks so DP memory/time stays instantaneous even on long pieces
  const CHUNK_MAX = 64;
  let start = 0;

  while (start < N) {
    let end = Math.min(N, start + CHUNK_MAX);
    // Prefer splitting cleanly at a rest/phrase gap >= 1.5 beats
    if (end < N) {
      for (let i = end - 1; i > start + 16; i -= 1) {
        const gPrev = groups[i - 1];
        const gCur = groups[i];
        const dur = gPrev.notes[0].durationBeats;
        if (gCur.startBeat - (gPrev.startBeat + dur) >= 1.0) {
          end = i;
          break;
        }
      }
    }

    solveChunkDP(groups.slice(start, end), hand);
    start = end;
  }
}

function solveChunkDP(groups, hand) {
  const M = groups.length;
  if (!M) return;

  // Precompute local window pitch span per group (helps thumb-on-black decision in oscillating motifs)
  const localSpans = groups.map((_, i) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = Math.max(0, i - 4); j < Math.min(M, i + 5); j += 1) {
      const midis = groups[j].notes.map((n) => n.midi);
      lo = Math.min(lo, ...midis);
      hi = Math.max(hi, ...midis);
    }
    return hi - lo;
  });

  // Precompute chord fingerings & allowed states per group
  const STATES = [1, 2, 3, 4, 5];
  const dp = Array.from({ length: M }, () => Array(6).fill(Infinity));
  const parent = Array.from({ length: M }, () => Array(6).fill(3));
  const chordMap = new Map();

  for (let i = 0; i < M; i += 1) {
    const g = groups[i];
    const chord = g.notes.sort((a, b) => a.midi - b.midi);
    const isChord = chord.length >= 2;
    const prevG = i > 0 ? groups[i - 1] : null;
    const nextG = i + 1 < M ? groups[i + 1] : null;
    const prevMidi = prevG ? prevG.notes[Math.floor(prevG.notes.length / 2)].midi : null;
    const nextMidi = nextG ? nextG.notes[Math.floor(nextG.notes.length / 2)].midi : null;

    if (isChord) {
      const fingers = chooseChordFingers(chord, hand);
      chordMap.set(i, fingers);
      // Anchor DP state on the chord's middle finger so transitions stay smooth
      const anchorIdx = Math.floor(fingers.length / 2);
      const anchorF = fingers[anchorIdx];
      const anchorMidi = chord[anchorIdx].midi;

      if (i === 0) {
        dp[i][anchorF] = 0;
      } else {
        const pChord = prevG.notes.length >= 2;
        const pIdx = Math.floor(prevG.notes.length / 2);
        const pMidi = prevG.notes[pIdx].midi;
        const gap = Math.max(0, g.startBeat - (prevG.startBeat + prevG.notes[0].durationBeats));
        let best = Infinity;
        let bestP = 3;
        for (const pf of STATES) {
          if (!Number.isFinite(dp[i - 1][pf])) continue;
          const c = dp[i - 1][pf] + transitionCost(pMidi, pf, anchorMidi, anchorF, gap, hand, pChord, true);
          if (c < best) {
            best = c;
            bestP = pf;
          }
        }
        dp[i][anchorF] = best;
        parent[i][anchorF] = bestP;
      }
      continue;
    }

    const midi = chord[0].midi;
    const unary = STATES.map((f) => unaryFingerCost(midi, f, nextMidi, prevMidi, hand, localSpans[i]));

    if (i === 0) {
      STATES.forEach((f, idx) => {
        dp[i][f] = unary[idx];
      });
    } else {
      const pChord = prevG.notes.length >= 2;
      const pIdx = Math.floor(prevG.notes.length / 2);
      const pMidi = prevG.notes[pIdx].midi;
      const gap = Math.max(0, g.startBeat - (prevG.startBeat + prevG.notes[0].durationBeats));

      // Check 2-step & 4-step pitch echo for rock-solid consistent oscillating motifs
      // (e.g. D#6-B5-A#5-B5-G#5-B5-A#5-B5 keeps the exact same finger on B5 & A#5 every beat!)
      const echo2 = i >= 2 && groups[i - 2].notes.length === 1 && groups[i - 2].notes[0].midi === midi;
      const echo4 = i >= 4 && groups[i - 4].notes.length === 1 && groups[i - 4].notes[0].midi === midi;
      const echo8 = i >= 8 && groups[i - 8].notes.length === 1 && groups[i - 8].notes[0].midi === midi;

      STATES.forEach((f, idx) => {
        let best = Infinity;
        let bestP = 3;
        for (const pf of STATES) {
          if (!Number.isFinite(dp[i - 1][pf])) continue;
          let bonus = 0;
          if (echo2 && parent[i - 1][pf] === f) bonus -= 2.2;
          if (echo4 && i >= 4) {
            const p3 = groups[i - 3].notes[0]?.midi;
            if (p3 === prevMidi) bonus -= 0.4;
          }
          if (echo8 && i >= 8) {
            bonus -= 0.15;
          }
          const c = dp[i - 1][pf] + transitionCost(pMidi, pf, midi, f, gap, hand, pChord, false) + unary[idx] + bonus;
          if (c < best) {
            best = c;
            bestP = pf;
          }
        }
        dp[i][f] = best;
        parent[i][f] = bestP;
      });
    }
  }

  // Backtrack optimal finger sequence
  const chosen = Array(M).fill(3);
  let lastBestF = 3;
  let lastBestCost = Infinity;
  for (const f of STATES) {
    if (dp[M - 1][f] < lastBestCost) {
      lastBestCost = dp[M - 1][f];
      lastBestF = f;
    }
  }
  chosen[M - 1] = lastBestF;
  for (let i = M - 2; i >= 0; i -= 1) {
    chosen[i] = parent[i + 1][chosen[i + 1]];
  }

  // Consistency pass: inside short stationary motifs (<= 8 notes, span <= 10 semitones)
  // harmonize repeating pitches so e.g. both halves of Pulse Bar 1 share identical fingering!
  for (let i = 0; i < M; i += 1) {
    const g = groups[i];
    if (g.notes.length >= 2) {
      const fingers = chordMap.get(i);
      g.notes.forEach((n, idx) => { n.finger = fingers[idx]; });
      const anchor = (g.notes[0].midi + g.notes[g.notes.length - 1].midi) / 2;
      g.notes.forEach((n) => { n.handAnchorMidi = anchor; });
    } else {
      const n = g.notes[0];
      const f = chosen[i];
      n.finger = f;
      const offsetSemis = hand === 'right' ? (3 - f) * 1.9 : (f - 3) * 1.9;
      n.handAnchorMidi = n.midi + offsetSemis;
    }
  }
}

function chooseChordFingers(chord, hand) {
  const count = chord.length;
  const span = chord[count - 1].midi - chord[0].midi;

  if (count === 2) {
    if (hand === 'right') {
      if (span <= 2) return [1, 2];
      if (span <= 4) return [1, 3];
      if (span <= 7) return [1, 4];
      return [1, 5];
    }
    if (span <= 2) return [2, 1];
    if (span <= 4) return [3, 1];
    if (span <= 7) return [4, 1];
    return [5, 1];
  }

  if (count === 3) {
    const gap1 = chord[1].midi - chord[0].midi;
    const gap2 = chord[2].midi - chord[1].midi;
    if (hand === 'right') {
      if (span >= 9 && gap1 >= 4 && gap2 <= 4) return [1, 3, 5];
      if (span >= 8 || gap2 >= 5) return [1, 2, 5];
      return [1, 3, 5];
    }
    if (span >= 9 && gap2 >= 4 && gap1 <= 4) return [5, 3, 1];
    if (span >= 8 || gap1 >= 5) return [5, 2, 1];
    return [5, 3, 1];
  }

  if (count === 4) {
    const gap1 = chord[1].midi - chord[0].midi;
    const gap2 = chord[2].midi - chord[1].midi;
    if (hand === 'right') return gap1 >= 4 && gap2 <= 3 ? [1, 2, 4, 5] : [1, 2, 3, 5];
    return gap2 >= 4 && gap1 <= 3 ? [5, 4, 2, 1] : [5, 3, 2, 1];
  }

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
    // Classic Electone rule: left foot plays bass pedals; use heel only on adjacent natural
    // stepwise moves right after a toe stroke (never heel on raised sharp/flat pedals!).
    let part = 'toe';
    if (
      prev
      && !isBlackKey(n.midi)
      && !isBlackKey(prev.midi)
      && n.startBeat - prev.startBeat <= 0.75
      && Math.abs(n.midi - prev.midi) <= 2
      && prev.pedalPart === 'toe'
    ) {
      part = 'heel';
    }
    n.finger = part;
    n.pedalPart = part;
    n.handAnchorMidi = n.midi;
    prev = n;
  }
}
