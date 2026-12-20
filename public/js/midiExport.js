/**
 * Dependency-free Standard MIDI File (SMF Format 1) exporter.
 * Writes Tempo, Time Signature, Key Signature, and separate Electone tracks (UK / LK / PK)
 * with expressive velocities matching p / mp / mf / f / ff, hairpins, and accents!
 */

import { computeExpressiveVelocity } from './dynamics.js';

function writeVarLen(val) {
  let v = Math.max(0, Math.round(val));
  const bytes = [v & 0x7f];
  while ((v >>= 7) > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
  }
  return bytes;
}

function u32be(n) {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function u16be(n) {
  return [(n >>> 8) & 0xff, n & 0xff];
}

function asciiBytes(str) {
  return Array.from(str).map((c) => c.charCodeAt(0) & 0x7f);
}

function makeTrack(events) {
  const data = [];
  for (const ev of events) {
    data.push(...writeVarLen(ev.delta), ...ev.bytes);
  }
  data.push(0x00, 0xff, 0x2f, 0x00); // End of Track
  return [...asciiBytes('MTrk'), ...u32be(data.length), ...data];
}

function expandNotesForForm(score, tier) {
  const tierNotes = score.notes.filter((n) => n.tier === tier);
  const ds = score.dsAlCoda;
  if (!ds) return tierNotes;
  const bpb = score.beatsPerMeasure || 4;
  const segnoBeat = ds.segnoMeasure * bpb;
  const toCodaEnd = (ds.toCodaMeasure + 1) * bpb;
  const dsEnd = (ds.dsMeasure + 1) * bpb;
  const codaBeat = ds.codaMeasure * bpb;

  const out = [];
  for (const n of tierNotes) {
    if (n.startBeat < dsEnd - 0.001) out.push(n);
  }
  const dsOffset = dsEnd - segnoBeat;
  for (const n of tierNotes) {
    if (n.startBeat >= segnoBeat - 0.001 && n.startBeat < toCodaEnd - 0.001) {
      out.push({ ...n, startBeat: n.startBeat + dsOffset });
    }
  }
  const codaOffset = dsEnd + (toCodaEnd - segnoBeat) - codaBeat;
  for (const n of tierNotes) {
    if (n.startBeat >= codaBeat - 0.001) {
      out.push({ ...n, startBeat: n.startBeat + codaOffset });
    }
  }
  return out;
}

export function exportScoreToMidiBytes(score) {
  const tpb = 480;
  const microPerBeat = Math.round(60000000 / Math.max(30, Math.min(240, score.bpm || 100)));
  const btPow = Math.max(0, Math.round(Math.log2(score.beatType || 4)));
  const sf = (score.keyFifths < 0 ? 256 + score.keyFifths : score.keyFifths) & 0xff;
  const mi = score.mode === 'minor' ? 1 : 0;

  const metaEvents = [
    { delta: 0, bytes: [0xff, 0x51, 0x03, (microPerBeat >>> 16) & 0xff, (microPerBeat >>> 8) & 0xff, microPerBeat & 0xff] },
    { delta: 0, bytes: [0xff, 0x58, 0x04, score.beatsPerMeasure || 4, btPow, 24, 8] },
    { delta: 0, bytes: [0xff, 0x59, 0x02, sf, mi] },
  ];

  const tracks = [makeTrack(metaEvents)];
  const tierDefs = [
    ['upper', 'Upper Keyboard (UK)', 0, 0],
    ['lower', 'Lower Keyboard (LK)', 1, 16],
    ['pedal', 'Pedalboard (PK)', 2, 32],
  ];

  for (const [tier, name, ch, program] of tierDefs) {
    const notes = expandNotesForForm(score, tier);
    if (!notes.length) continue;

    const raw = [];
    for (const n of notes) {
      const start = Math.max(0, Math.round(n.startBeat * tpb));
      const end = Math.max(start + 60, Math.round((n.startBeat + n.durationBeats) * tpb));
      const expr = computeExpressiveVelocity(score, n, { isChordTop: true });
      const vel = Math.max(24, Math.min(124, Math.round(expr.velocity * 120)));
      raw.push({ tick: start, order: 1, bytes: [0x90 | ch, n.midi & 0x7f, vel] });
      raw.push({ tick: end, order: 0, bytes: [0x80 | ch, n.midi & 0x7f, 0] });
    }
    raw.sort((a, b) => a.tick - b.tick || a.order - b.order);

    const nameBytes = asciiBytes(name);
    const events = [
      { delta: 0, bytes: [0xff, 0x03, nameBytes.length, ...nameBytes] },
      { delta: 0, bytes: [0xc0 | ch, program & 0x7f] },
    ];
    let lastTick = 0;
    for (const r of raw) {
      events.push({ delta: Math.max(0, r.tick - lastTick), bytes: r.bytes });
      lastTick = r.tick;
    }
    tracks.push(makeTrack(events));
  }

  const header = [...asciiBytes('MThd'), ...u32be(6), ...u16be(1), ...u16be(tracks.length), ...u16be(tpb)];
  const all = [...header];
  for (const t of tracks) all.push(...t);
  return new Uint8Array(all);
}

export function triggerMidiDownload(midiBytes, title = 'keyflow_score') {
  const safeName = title.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase() || 'score';
  const blob = new Blob([midiBytes], { type: 'audio/midi' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.mid`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
