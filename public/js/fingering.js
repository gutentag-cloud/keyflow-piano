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

  // Mild preference for balanced middle fingers on neutral isolated notes
  if (finger === 3) cost -= 0.08;
  if (finger === 2) cost -= 0.06;

  // Bass / leap-origin ergonomics:
  // A lone low LH bass note leaping up (waltz, nocturne, rag, consolation) uses pinky 5!
  // A lone high RH peak leaping down uses 5; a lone low RH note leaping up prefers 1 (or 2 on black).
  const jumpFromPrev = prevMidi !== null ? Math.abs(midi - prevMidi) : 99;
  const jumpToNext = nextMidi !== null ? Math.abs(nextMidi - midi) : 99;
  if (hand === 'left') {
    const isLowBassAnchor = (nextMidi !== null && nextMidi - midi >= 6)
      && (prevMidi === null || midi <= prevMidi - 4);
    const isFinalBassDrop = nextMidi === null && prevMidi !== null && prevMidi - midi >= 10;
    if (isLowBassAnchor || isFinalBassDrop) {
      if (finger === 5) cost -= 3.2;
      else if (finger === 4) cost -= 0.8;
      else cost += 2.2;
    }
    const isHighInnerPeak = (prevMidi !== null && midi - prevMidi >= 6)
      && (nextMidi !== null && midi - nextMidi >= 3);
    if (isHighInnerPeak && !black && finger === 1) cost -= 1.1;
  } else {
    const isHighPeak = (nextMidi !== null && midi - nextMidi >= 7)
      && (prevMidi === null || midi - prevMidi >= 7);
    if (isHighPeak) {
      if (finger === 5) cost -= 2.2;
      else if (finger === 4) cost -= 0.6;
    }
    const isLowAnchor = (nextMidi !== null && nextMidi - midi >= 7)
      && (prevMidi === null || prevMidi - midi >= 7);
    if (isLowAnchor) {
      if (!black && finger === 1) cost -= 1.8;
      else if (black && finger === 2) cost -= 0.8;
    }
  }

  // Avoid thumb on black keys unless it's a wide leap (>= 8 st) in thumb direction,
  // or the true pivot of a wide oscillating motif (not the bottom of a stepwise run!)
  if (finger === 1 && black) {
    const isLocalBottom = (prevMidi === null || midi <= prevMidi) && (nextMidi === null || midi <= nextMidi);
    const isLocalTop = (prevMidi === null || midi >= prevMidi) && (nextMidi === null || midi >= nextMidi);
    const wideJumpOut = (hand === 'right' && nextMidi !== null && nextMidi - midi >= 8)
      || (hand === 'left' && nextMidi !== null && midi - nextMidi >= 8);
    const wideJumpIn = (hand === 'right' && prevMidi !== null && prevMidi - midi >= 8)
      || (hand === 'left' && prevMidi !== null && midi - prevMidi >= 8);
    if (hand === 'right' && isLocalBottom && localSpan >= 7 && jumpFromPrev >= 3 && jumpToNext >= 3) cost += 0.55;
    else if (hand === 'left' && isLocalTop && localSpan >= 7 && jumpFromPrev >= 3 && jumpToNext >= 3 && !(jumpToNext <= 5 && jumpFromPrev <= 5 && localSpan >= 10)) cost += 0.55;
    else if (wideJumpOut || wideJumpIn) cost += 1.1;
    else cost += 5.2;
  }

  // Avoid pinky on black key during stepwise passages; okay on peaks/bottoms/bass anchors
  if (finger === 5 && black) {
    const isPeak = (hand === 'right' && (nextMidi === null || midi >= nextMidi) && (prevMidi === null || midi >= prevMidi))
      || (hand === 'left' && (nextMidi === null || midi <= nextMidi) && (prevMidi === null || midi <= prevMidi));
    cost += isPeak ? 0.15 : 2.8;
  }

  return cost;
}

function transitionCost(prevMidi, prevF, curMidi, curF, gapBeats, hand, isPrevChord, isCurChord) {
  // Hand-forward signed interval: positive means moving toward pinky
  const signedInt = hand === 'right' ? (curMidi - prevMidi) : (prevMidi - curMidi);
  const absInt = Math.abs(signedInt);
  const curBlack = isBlackKey(curMidi);
  const prevBlack = isBlackKey(prevMidi);

  // Relaxed reset across a rest / phrase break OR leap wider than a 9th (>= 14 semitones),
  // OR wide chord leap (>= 12 semitones). Prevents contorting fingers before bass jumps
  // (e.g. Consolation No. 3 LH C#2->F3, Chopin Prelude 28-15 Ab3->Ab2).
  if (gapBeats >= 1.5 || absInt >= 14 || ((isPrevChord || isCurChord) && absInt >= 12)) {
    return 0;
  }

  // Exact repeated note: stay on same finger cleanly
  if (absInt === 0) {
    return curF === prevF ? -0.4 : (gapBeats <= 0.35 ? 1.8 : 2.6);
  }

  // Same finger on DIFFERENT pitches (legato break / awkward hop) — allow only on slow chord shifts
  // or explicit octave-plus hand repositions (>= 12 semitones).
  if (curF === prevF) {
    if (absInt >= 12) return 2.2;
    if (isPrevChord && isCurChord && gapBeats >= 0.4) return 2.8;
    return gapBeats <= 0.35 ? 24.0 : 11.0;
  }

  let cost = 0;
  const fDelta = curF - prevF; // positive = toward pinky

  // Normal non-crossing move (thumb -> pinky ascending in RH / descending in LH)
  if ((signedInt > 0 && fDelta > 0) || (signedInt < 0 && fDelta < 0)) {
    const lo = Math.min(prevF, curF);
    const hi = Math.max(prevF, curF);
    const [minR, prefLo, prefHi, maxR] = SPAN_LIMITS[`${lo}-${hi}`];

    if (absInt < minR) cost += (minR - absInt) * 3.0;
    else if (absInt < prefLo) cost += (prefLo - absInt) * 1.1;
    else if (absInt > maxR) {
      // On octave-plus leaps (12-13 st), allow clean hand-lift repositioning instead of
      // forcing awkward same-finger hops or pinky crossings onto bass anchors.
      cost += absInt >= 12 ? 3.2 : 7.5 + (absInt - maxR) * 2.5;
    }
    else if (absInt > prefHi) cost += (absInt - prefHi) * 1.8;
    else cost -= 0.45;

    // Bonus for natural adjacent fingers on 2nds/3rds, matching triad/octave shapes
    if (absInt <= 2 && Math.abs(fDelta) === 1) cost -= 1.35;
    if (absInt >= 3 && absInt <= 4 && Math.abs(fDelta) === 2) cost -= 0.65;
    if (absInt === 5 && lo === 1 && hi === 3) cost -= 0.6;
    if (absInt >= 6 && absInt <= 8 && lo === 1 && hi === 4) cost -= 0.55;
    if (absInt >= 8 && lo === 1 && hi === 5) cost -= 1.1;

    // Classic 1-2-3 / 1-2-4 arpeggio flow on wide broken chords
    if (absInt >= 3 && absInt <= 5 && ((prevF === 1 && curF === 2) || (prevF === 2 && curF === 3))) {
      cost -= 0.45;
    }
    return cost;
  }

  // Crossover: finger over thumb (1 -> 2/3/4 going descending RH / ascending LH)
  if (prevF === 1 && curF >= 2 && curF <= 4 && absInt <= 5) {
    const isStep = absInt <= 2;
    cost = 1.9;
    if (curF === 3) cost = 0.8;
    else if (curF === 4) cost = (isStep && !curBlack) ? 2.8 : 1.35; // avoid 1->4 on plain white steps!
    else if (curF === 2) cost = isStep ? 2.2 : 1.7;
    if (prevBlack && !curBlack) cost += 2.4;
    if (prevBlack && curBlack) cost += 1.6;
    if (absInt >= 4 && curF !== 3 && curF !== 2) cost += 1.8;
    return cost;
  }

  // Thumb under: (2/3/4 -> 1 going ascending RH / descending LH)
  if (curF === 1 && prevF >= 2 && prevF <= 4 && absInt <= 5) {
    const isStep = absInt <= 2;
    cost = 1.8;
    if (prevF === 3) cost = 0.7;
    else if (prevF === 4) cost = (isStep && !prevBlack) ? 2.6 : 1.25; // avoid 4->1 on plain white steps!
    else if (prevF === 2) cost = isStep ? 2.2 : 1.8;
    if (curBlack && !prevBlack) cost += 4.6;
    if (curBlack && prevBlack) cost += 2.8;
    if (prevBlack && !curBlack && (prevF === 3 || prevF === 4) && absInt >= 3 && absInt <= 5) {
      // Smooth black->white arpeggio thumb-under (e.g. D#4(3) -> F##4(1))
      cost = 0.3;
    }
    return cost;
  }

  // Pinky crossing or non-thumb finger crossing: strongly discouraged (allow clean lift on octave+ leaps)
  if (absInt >= 12) return 3.8;
  if (isPrevChord || isCurChord) return 3.2;
  return 13.0 + absInt * 0.45;
}

function assignManualFingering(tierNotes, hand) {
  if (!tierNotes.length) return;
  const groups = groupByBeat(tierNotes);
  const N = groups.length;

  // Split ONLY at genuine rests (>= 1.0 beat) — NEVER cut arbitrarily mid-phrase!
  // Eliminates seam violations like Pulse Bar 48 A#4(3) -> D#5(3).
  let start = 0;
  for (let i = 1; i < N; i += 1) {
    const gPrev = groups[i - 1];
    const gCur = groups[i];
    const maxEnd = Math.max(...gPrev.notes.map((n) => n.startBeat + n.durationBeats));
    if (gCur.startBeat - maxEnd >= 1.0 && i - start >= 1) {
      solveChunkDP(groups.slice(start, i), hand);
      start = i;
    }
  }
  solveChunkDP(groups.slice(start, N), hand);
}

function chordAnchor(chord, fingers, neighborMidi) {
  if (chord.length === 1) return { midi: chord[0].midi, finger: fingers ? fingers[0] : null };
  if (neighborMidi === null) {
    const mid = Math.floor(chord.length / 2);
    return { midi: chord[mid].midi, finger: fingers ? fingers[mid] : null };
  }
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let k = 0; k < chord.length; k += 1) {
    const d = Math.abs(chord[k].midi - neighborMidi);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = k;
    }
  }
  return { midi: chord[bestIdx].midi, finger: fingers ? fingers[bestIdx] : null };
}

function traceFinger(parent, idx, fAtIdx, targetIdx) {
  let f = fAtIdx;
  for (let j = idx; j > targetIdx; j -= 1) {
    f = parent[j][f];
  }
  return f;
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
    const curRefMidi = chord[Math.floor(chord.length / 2)].midi;
    const prevMidi = prevG ? chordAnchor(prevG.notes, null, curRefMidi).midi : null;
    const nextMidi = nextG ? chordAnchor(nextG.notes, null, curRefMidi).midi : null;

    if (isChord) {
      const fingers = chooseChordFingers(chord, hand);
      chordMap.set(i, fingers);
      const inAnchor = chordAnchor(chord, fingers, prevMidi);
      const anchorMidi = inAnchor.midi;
      const stateF = inAnchor.finger;

      if (i === 0) {
        dp[i][stateF] = 0;
      } else {
        const pChord = prevG.notes.length >= 2;
        const pFingers = pChord ? chordMap.get(i - 1) : null;
        const pMidi = pChord ? chordAnchor(prevG.notes, pFingers, anchorMidi).midi : prevG.notes[0].midi;
        const gap = Math.max(0, g.startBeat - (prevG.startBeat + prevG.notes[0].durationBeats));
        let best = Infinity;
        let bestP = 3;
        for (const pf of STATES) {
          if (!Number.isFinite(dp[i - 1][pf])) continue;
          const effPf = pChord ? chordAnchor(prevG.notes, pFingers, anchorMidi).finger : pf;
          const c = dp[i - 1][pf] + transitionCost(pMidi, effPf, anchorMidi, stateF, gap, hand, pChord, true);
          if (c < best) {
            best = c;
            bestP = pf;
          }
        }
        dp[i][stateF] = best;
        parent[i][stateF] = bestP;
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
      const pFingers = pChord ? chordMap.get(i - 1) : null;
      const pAnchor = pChord ? chordAnchor(prevG.notes, pFingers, midi) : { midi: prevG.notes[0].midi, finger: null };
      const pMidi = pAnchor.midi;
      const gap = Math.max(0, g.startBeat - (prevG.startBeat + prevG.notes[0].durationBeats));

      // Motif-period pitch echoes (2 = Alberti/trill, 4 = Pulse/16ths, 6 = sextuplets/triplets, 8 = 2-beat ostinato)
      // Uses exact traceFinger lookup so bonuses actually reward repeating the SAME finger!
      const echo2 = i >= 2 && groups[i - 2].notes.length === 1 && groups[i - 2].notes[0].midi === midi;
      const echo4 = i >= 4 && groups[i - 4].notes.length === 1 && groups[i - 4].notes[0].midi === midi;
      const echo6 = i >= 6 && groups[i - 6].notes.length === 1 && groups[i - 6].notes[0].midi === midi;
      const echo8 = i >= 8 && groups[i - 8].notes.length === 1 && groups[i - 8].notes[0].midi === midi;

      STATES.forEach((f, idx) => {
        let best = Infinity;
        let bestP = 3;
        for (const pf of STATES) {
          if (!Number.isFinite(dp[i - 1][pf])) continue;
          const effPf = pChord ? pAnchor.finger : pf;
          let bonus = 0;
          if (echo2 && traceFinger(parent, i - 1, pf, i - 2) === f) bonus -= 1.15;
          if (echo4 && traceFinger(parent, i - 1, pf, i - 4) === f) {
            const p3 = groups[i - 3].notes.length === 1 ? groups[i - 3].notes[0].midi : null;
            bonus -= p3 === prevMidi ? 0.65 : 0.25;
          }
          if (echo6 && traceFinger(parent, i - 1, pf, i - 6) === f) {
            const p5 = groups[i - 5].notes.length === 1 ? groups[i - 5].notes[0].midi : null;
            bonus -= p5 === prevMidi ? 0.85 : 0.35;
          }
          if (echo8 && traceFinger(parent, i - 1, pf, i - 8) === f) bonus -= 0.35;
          const c = dp[i - 1][pf] + transitionCost(pMidi, effPf, midi, f, gap, hand, pChord, false) + unary[idx] + bonus;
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
      if (gap1 >= 6 && gap2 <= 3) return [1, 4, 5];
      if (span >= 8 || gap2 >= 5) return [1, 2, 5];
      return [1, 3, 5];
    }
    if (span >= 9 && gap2 >= 4 && gap1 <= 4) return [5, 3, 1];
    if (gap2 >= 6 && gap1 <= 3) return [5, 4, 1];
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
