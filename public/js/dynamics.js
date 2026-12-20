/**
 * Shared Musical Dynamics & Expression Engine
 * Maps standard markings (ppp..fff), hairpins (cresc. / dim.), and accents (>)
 * into authentic piano velocity curves, tone brightness, and UI mood states.
 */

export const DYNAMIC_LEVELS = {
  ppp: 0.14,
  pp: 0.20,
  p: 0.30,
  mp: 0.46,
  mf: 0.64,
  f: 0.84,
  ff: 0.98,
  fff: 1.00,
};

export const DYNAMIC_ORDER = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'];

export function levelToMark(level) {
  if (level <= 0.17) return 'ppp';
  if (level <= 0.25) return 'pp';
  if (level <= 0.38) return 'p';
  if (level <= 0.55) return 'mp';
  if (level <= 0.74) return 'mf';
  if (level <= 0.91) return 'f';
  return 'ff';
}

export function levelToMood(level) {
  if (level <= 0.36) return { key: 'sleepy', color: '#c4b5fd', glow: 'rgba(196, 181, 253, 0.28)', label: 'soft' };
  if (level <= 0.54) return { key: 'calm', color: '#67e8f9', glow: 'rgba(103, 232, 249, 0.26)', label: 'gentle' };
  if (level <= 0.73) return { key: 'happy', color: '#fcd34d', glow: 'rgba(252, 211, 77, 0.28)', label: 'warm' };
  if (level <= 0.90) return { key: 'bright', color: '#fb923c', glow: 'rgba(251, 146, 60, 0.32)', label: 'bold' };
  return { key: 'starry', color: '#fb7185', glow: 'rgba(251, 113, 133, 0.38)', label: 'grand' };
}

/**
 * Evaluates the live musical dynamic at a given beat, smoothly interpolating
 * across crescendo / diminuendo hairpins and honoring D.S. al Coda naturally.
 */
export function getDynamicAtBeat(score, beat) {
  const dynamics = Array.isArray(score?.dynamics) ? score.dynamics : [];
  const hairpins = Array.isArray(score?.hairpins) ? score.hairpins : [];

  let mark = 'mf';
  let baseLevel = DYNAMIC_LEVELS.mf;
  let lastBeat = -1;

  for (const d of dynamics) {
    if (d.beat <= beat + 0.001 && d.beat >= lastBeat) {
      lastBeat = d.beat;
      mark = d.mark in DYNAMIC_LEVELS ? d.mark : 'mf';
      baseLevel = DYNAMIC_LEVELS[mark];
    }
  }

  let level = baseLevel;
  let inHairpin = null;
  for (const h of hairpins) {
    if (h.startBeat < lastBeat - 0.001) continue; // Explicit new dynamic overrides prior hairpin
    if (beat >= h.startBeat - 0.001 && beat < h.endBeat - 0.001) {
      const span = Math.max(0.01, h.endBeat - h.startBeat);
      const t = Math.max(0, Math.min(1, (beat - h.startBeat) / span));
      const fromVal = typeof h.from === 'number' ? h.from : (DYNAMIC_LEVELS[h.from] ?? baseLevel);
      const toVal = typeof h.to === 'number' ? h.to : (DYNAMIC_LEVELS[h.to] ?? (h.type === 'dim' ? Math.max(0.26, fromVal - 0.2) : Math.min(0.98, fromVal + 0.2)));
      // Gentle S-curve easing feels more musical than a robotic linear ramp
      const eased = t * t * (3 - 2 * t);
      level = fromVal + (toVal - fromVal) * eased;
      mark = levelToMark(level);
      inHairpin = h.type;
      break;
    }
  }

  const mood = levelToMood(level);
  return { mark, level, inHairpin, mood };
}

/**
 * Checks whether a note at `beat` and `tier` carries an engraved accent (>).
 */
export function isNoteAccented(score, note) {
  const accents = score?.accents;
  if (!Array.isArray(accents) || !accents.length) return false;
  for (const a of accents) {
    if (Math.abs(a.beat - note.startBeat) <= 0.04) {
      if (!a.tier || a.tier === 'all' || a.tier === note.tier) return true;
    }
  }
  return false;
}

/**
 * Computes an expressive, human piano velocity (0.14..1.0) for a single note.
 */
export function computeExpressiveVelocity(score, note, { isChordTop = true } = {}) {
  const dyn = getDynamicAtBeat(score, note.startBeat);
  const bpb = score?.beatsPerMeasure || 4;
  const beatInBar = ((note.startBeat % bpb) + bpb) % bpb;
  const isDownbeat = Math.abs(beatInBar) < 0.05;
  const isBeatHead = Math.abs(beatInBar - Math.round(beatInBar)) < 0.05;
  const accented = isNoteAccented(score, note);

  let tierMult = 1.0;
  if (note.tier === 'lower') tierMult = 0.72;
  else if (note.tier === 'pedal') tierMult = 0.80;
  else if (!isChordTop) tierMult = 0.82; // Sing the top melody voice over inner chord tones!

  // Scale phrasing nuances proportionally so p stays genuinely hushed & ff soars!
  const metricNudge = dyn.level * (isDownbeat ? 0.08 : isBeatHead ? 0.03 : -0.04);
  const accentBoost = accented ? 0.13 : 0;
  const contourNudge = note.tier === 'upper'
    ? dyn.level * Math.max(-0.04, Math.min(0.06, (note.midi - 68) * 0.004))
    : 0;

  // Tiny subtle phrasing variation deterministic per beat so repeated bars breathe naturally
  const phraseWave = dyn.level * Math.sin(note.startBeat * 0.55) * 0.03;

  const raw = dyn.level * tierMult + metricNudge + accentBoost + contourNudge + phraseWave;
  return {
    velocity: Math.max(0.14, Math.min(1.0, raw)),
    accented,
    dynamic: dyn,
  };
}
