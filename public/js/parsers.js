/**
 * Safe parsers for MusicXML (.musicxml / .xml), Standard MIDI (.mid),
 * ABC Notation (.abc), and Quick ABCDEFG Note Text.
 * Supports Electone 3-tier parts (UK / LK / PK) and Piano (RH / LH).
 */

import {
  normalizeScore,
  getKeyAlterMap,
  midiToSpelledNote,
  pitchPartsToMidi,
  alterToAscii,
  clampFifths,
  parsePitchString,
} from './musicTheory.js';

const ABC_KEY_TO_FIFTHS = {
  C: [0, 'major'], G: [1, 'major'], D: [2, 'major'], A: [3, 'major'],
  E: [4, 'major'], B: [5, 'major'], 'F#': [6, 'major'], 'C#': [7, 'major'],
  F: [-1, 'major'], BB: [-2, 'major'], EB: [-3, 'major'], AB: [-4, 'major'],
  DB: [-5, 'major'], GB: [-6, 'major'], CB: [-7, 'major'],
  AM: [0, 'minor'], EM: [1, 'minor'], BM: [2, 'minor'], 'F#M': [3, 'minor'],
  'C#M': [4, 'minor'], 'G#M': [5, 'minor'], 'D#M': [6, 'minor'], 'A#M': [7, 'minor'],
  DM: [-1, 'minor'], GM: [-2, 'minor'], CM: [-3, 'minor'], FM: [-4, 'minor'],
  BBM: [-5, 'minor'], EBM: [-6, 'minor'], ABM: [-7, 'minor'],
};

export function parseMusicXML(xmlText, fallbackTitle = 'MusicXML Piece') {
  if (typeof xmlText !== 'string' || xmlText.length === 0) {
    throw new Error('Empty MusicXML file.');
  }
  if (xmlText.length > 10 * 1024 * 1024) {
    throw new Error('MusicXML file is too large (max 10 MB).');
  }
  if (/<!\s*(ENTITY|ELEMENT|ATTLIST)/i.test(xmlText) || /xi:include/i.test(xmlText)) {
    throw new Error('Rejected MusicXML containing disallowed XML declarations.');
  }
  const sanitizedXml = xmlText.replace(/<!DOCTYPE[\s\S]*?>/gi, '');

  const parser = new DOMParser();
  const doc = parser.parseFromString(sanitizedXml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Invalid MusicXML structure.');
  }

  const titleEl = doc.querySelector('work > work-title') || doc.querySelector('movement-title');
  const composerEl = doc.querySelector('identification > creator[type="composer"]') || doc.querySelector('identification > creator');
  const title = titleEl?.textContent?.trim() || fallbackTitle;
  const composer = composerEl?.textContent?.trim() || '';

  const parts = Array.from(doc.querySelectorAll('part'));
  if (!parts.length) throw new Error('No musical parts found in MusicXML.');

  let globalFifths = 0;
  let globalMode = 'major';
  let beatsPerMeasure = 4;
  let beatType = 4;
  let bpm = 100;
  let foundKey = false;
  let foundTime = false;
  let foundTempo = false;

  const notes = [];
  const dynamics = [];
  const hairpins = [];
  const accents = [];
  const openTies = new Map();
  let openWedge = null;

  parts.forEach((partEl, partIdx) => {
    let divisions = 1;
    let measureStartBeat = 0;
    const measures = Array.from(partEl.querySelectorAll(':scope > measure'));
    for (const measureEl of measures) {
      const soundTempo = measureEl.querySelector('sound[tempo]');
      if (soundTempo && !foundTempo) {
        const t = Number.parseFloat(soundTempo.getAttribute('tempo'));
        if (Number.isFinite(t) && t >= 30 && t <= 240) {
          bpm = Math.round(t);
          foundTempo = true;
        }
      }

      let cursorBeat = measureStartBeat;
      let lastNoteStartBeat = measureStartBeat;
      let maxBeatInMeasure = measureStartBeat;

      for (const child of Array.from(measureEl.children)) {
        const tag = child.tagName.toLowerCase();
        if (tag === 'attributes') {
          const divEl = child.querySelector('divisions');
          if (divEl) {
            const d = Number.parseFloat(divEl.textContent);
            if (d > 0) divisions = d;
          }
          const fifthsEl = child.querySelector('key > fifths');
          if (fifthsEl && !foundKey) {
            globalFifths = clampFifths(Number.parseInt(fifthsEl.textContent, 10));
            const modeEl = child.querySelector('key > mode');
            if (modeEl && modeEl.textContent.trim().toLowerCase() === 'minor') globalMode = 'minor';
            foundKey = true;
          }
          const beatsEl = child.querySelector('time > beats');
          const beatTypeEl = child.querySelector('time > beat-type');
          if (beatsEl && beatTypeEl && !foundTime) {
            const b = Number.parseInt(beatsEl.textContent, 10);
            const bt = Number.parseInt(beatTypeEl.textContent, 10);
            if (b > 0 && bt > 0) {
              beatsPerMeasure = b;
              beatType = bt;
              foundTime = true;
            }
          }
        } else if (tag === 'direction') {
          const dynEl = child.querySelector('direction-type > dynamics');
          if (dynEl && dynEl.firstElementChild) {
            const mark = dynEl.firstElementChild.tagName.toLowerCase();
            if (/^(ppp|pp|p|mp|mf|f|ff|fff)$/.test(mark)) {
              dynamics.push({ beat: cursorBeat, mark });
            }
          }
          const wedgeEl = child.querySelector('direction-type > wedge');
          if (wedgeEl) {
            const wt = wedgeEl.getAttribute('type');
            if (wt === 'crescendo' || wt === 'diminuendo') {
              openWedge = { startBeat: cursorBeat, type: wt === 'diminuendo' ? 'dim' : 'cresc' };
            } else if (wt === 'stop' && openWedge) {
              hairpins.push({ startBeat: openWedge.startBeat, endBeat: Math.max(openWedge.startBeat + 0.5, cursorBeat), type: openWedge.type });
              openWedge = null;
            }
          }
        } else if (tag === 'backup') {
          const dur = Number.parseFloat(child.querySelector('duration')?.textContent || '0');
          cursorBeat = Math.max(measureStartBeat, cursorBeat - dur / divisions);
        } else if (tag === 'forward') {
          const dur = Number.parseFloat(child.querySelector('duration')?.textContent || '0');
          cursorBeat += dur / divisions;
          maxBeatInMeasure = Math.max(maxBeatInMeasure, cursorBeat);
        } else if (tag === 'note') {
          if (child.querySelector('grace')) continue;
          const durDiv = Number.parseFloat(child.querySelector('duration')?.textContent || '0');
          const durationBeats = durDiv > 0 ? durDiv / divisions : 0.5;
          const isChord = Boolean(child.querySelector('chord'));
          const isRest = Boolean(child.querySelector('rest'));

          const startBeat = isChord ? lastNoteStartBeat : cursorBeat;
          if (!isChord) {
            lastNoteStartBeat = cursorBeat;
            cursorBeat += durationBeats;
            maxBeatInMeasure = Math.max(maxBeatInMeasure, cursorBeat);
          }
          if (isRest) continue;

          const pitchEl = child.querySelector('pitch');
          if (!pitchEl) continue;
          const step = (pitchEl.querySelector('step')?.textContent || '').trim().toUpperCase();
          const alter = Number.parseInt(pitchEl.querySelector('alter')?.textContent || '0', 10) || 0;
          const octave = Number.parseInt(pitchEl.querySelector('octave')?.textContent || '4', 10);
          if (!/^[A-G]$/.test(step)) continue;

          const staffNum = Number.parseInt(child.querySelector('staff')?.textContent || '1', 10);
          const midi = pitchPartsToMidi(step, alter, octave);
          let tier = 'upper';
          if (staffNum >= 3 || partIdx >= 2) tier = 'pedal';
          else if (staffNum === 2 || partIdx === 1) tier = 'lower';
          else if (!child.querySelector('staff') && midi < 55) tier = 'lower';

          const pitchStr = `${step}${alterToAscii(alter)}${octave}`;
          if (child.querySelector('notations > articulations > accent')) {
            accents.push({ beat: startBeat, tier });
          }
          const tieEls = Array.from(child.querySelectorAll('tie'));
          const hasTieStart = tieEls.some((el) => el.getAttribute('type') === 'start');
          const hasTieStop = tieEls.some((el) => el.getAttribute('type') === 'stop');
          const tieKey = `${partIdx}:${staffNum}:${pitchStr}`;

          if (hasTieStop && openTies.has(tieKey)) {
            const existing = openTies.get(tieKey);
            existing.durationBeats += durationBeats;
            if (!hasTieStart) openTies.delete(tieKey);
          } else {
            const noteObj = { pitch: pitchStr, startBeat, durationBeats, tier };
            notes.push(noteObj);
            if (hasTieStart) openTies.set(tieKey, noteObj);
          }
        }
      }

      const expectedMeasureLen = beatsPerMeasure * (4 / beatType);
      measureStartBeat = Math.max(maxBeatInMeasure, measureStartBeat + expectedMeasureLen);
    }
  });

  if (!notes.length) throw new Error('MusicXML parsed cleanly but contained no playable notes.');

  return normalizeScore({
    title,
    composer,
    keyFifths: globalFifths,
    mode: globalMode,
    beatsPerMeasure,
    beatType,
    bpm,
    dynamics,
    hairpins,
    accents,
    notes,
  });
}

export function parseMIDI(arrayBuffer, fallbackTitle = 'MIDI Piece') {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 14) throw new Error('MIDI file is too small.');

  const view = new DataView(arrayBuffer);
  const headerStr = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (headerStr !== 'MThd') throw new Error('Invalid MIDI header (expected MThd).');

  const headerLen = view.getUint32(4);
  const trackCount = view.getUint16(10);
  const division = view.getUint16(12);
  if (division & 0x8000) throw new Error('SMPTE MIDI timing is not supported.');
  const ticksPerBeat = division || 480;

  let offset = 8 + headerLen;
  let keyFifths = 0;
  let mode = 'major';
  let beatsPerMeasure = 4;
  let beatType = 4;
  let bpm = 108;
  let trackTitle = '';

  const rawTracks = [];

  for (let t = 0; t < trackCount && offset + 8 <= bytes.length; t += 1) {
    const chunkId = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const chunkLen = view.getUint32(offset + 4);
    offset += 8;
    const trackEnd = Math.min(bytes.length, offset + chunkLen);

    if (chunkId !== 'MTrk') {
      offset = trackEnd;
      continue;
    }

    let pos = offset;
    let absTick = 0;
    let runningStatus = 0;
    let name = '';
    const activeNotes = new Map();
    const trackNotes = [];

    const readVLQ = () => {
      let val = 0;
      let count = 0;
      while (pos < trackEnd && count < 4) {
        const b = bytes[pos++];
        val = (val << 7) | (b & 0x7f);
        count += 1;
        if ((b & 0x80) === 0) break;
      }
      return val;
    };

    while (pos < trackEnd) {
      absTick += readVLQ();
      if (pos >= trackEnd) break;
      let status = bytes[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos += 1;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        const metaType = bytes[pos++];
        const len = readVLQ();
        const dataStart = pos;
        if (metaType === 0x51 && len === 3 && dataStart + 3 <= trackEnd) {
          const microPerBeat = (bytes[dataStart] << 16) | (bytes[dataStart + 1] << 8) | bytes[dataStart + 2];
          if (microPerBeat > 0) bpm = Math.round(60000000 / microPerBeat);
        } else if (metaType === 0x58 && len >= 2 && dataStart + 2 <= trackEnd) {
          beatsPerMeasure = bytes[dataStart];
          beatType = 1 << bytes[dataStart + 1];
        } else if (metaType === 0x59 && len === 2 && dataStart + 2 <= trackEnd) {
          const sf = bytes[dataStart] > 127 ? bytes[dataStart] - 256 : bytes[dataStart];
          keyFifths = clampFifths(sf);
          mode = bytes[dataStart + 1] === 1 ? 'minor' : 'major';
        } else if (metaType === 0x03 && len > 0 && dataStart + len <= trackEnd) {
          const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(dataStart, dataStart + len)).trim();
          if (decoded && decoded.length <= 80) {
            if (!name) name = decoded;
            if (!trackTitle) trackTitle = decoded;
          }
        }
        pos = Math.min(trackEnd, dataStart + len);
      } else if (status === 0xf0 || status === 0xf7) {
        pos = Math.min(trackEnd, pos + readVLQ());
      } else {
        const eventType = status & 0xf0;
        const channel = status & 0x0f;
        if (eventType === 0x90 || eventType === 0x80) {
          const noteNum = bytes[pos++];
          const velocity = bytes[pos++];
          if (channel === 9) continue;
          const key = `${channel}:${noteNum}`;
          if (eventType === 0x90 && velocity > 0) {
            if (activeNotes.has(key)) {
              const prev = activeNotes.get(key);
              trackNotes.push({
                midi: noteNum,
                startBeat: prev.startTick / ticksPerBeat,
                durationBeats: Math.max(0.125, (absTick - prev.startTick) / ticksPerBeat),
              });
            }
            activeNotes.set(key, { startTick: absTick, velocity });
          } else if (activeNotes.has(key)) {
            const prev = activeNotes.get(key);
            trackNotes.push({
              midi: noteNum,
              startBeat: prev.startTick / ticksPerBeat,
              durationBeats: Math.max(0.125, (absTick - prev.startTick) / ticksPerBeat),
            });
            activeNotes.delete(key);
          }
        } else if (eventType === 0xc0 || eventType === 0xd0) {
          pos += 1;
        } else if (eventType === 0xa0 || eventType === 0xb0 || eventType === 0xe0) {
          pos += 2;
        } else {
          break;
        }
      }
    }

    if (trackNotes.length > 0) {
      const avgMidi = trackNotes.reduce((s, n) => s + n.midi, 0) / trackNotes.length;
      rawTracks.push({ trackNotes, avgMidi, name: name.toLowerCase() });
    }
    offset = trackEnd;
  }

  if (!rawTracks.length) throw new Error('No playable note tracks found in this MIDI file.');

  const combinedNotes = [];
  if (rawTracks.length >= 3) {
    // Electone 3-track MIDI support (Upper, Lower, Pedal)
    const sorted = [...rawTracks].sort((a, b) => b.avgMidi - a.avgMidi);
    sorted.forEach((trk, idx) => {
      let tier = idx === 0 ? 'upper' : idx === 1 ? 'lower' : 'pedal';
      if (/ped|bass/.test(trk.name) && idx >= 2) tier = 'pedal';
      else if (/low|lk|left|accomp/.test(trk.name)) tier = 'lower';
      else if (/up|uk|right|melody|lead/.test(trk.name)) tier = 'upper';
      for (const n of trk.trackNotes) {
        const spelled = midiToSpelledNote(n.midi, keyFifths);
        combinedNotes.push({ ...n, pitch: spelled.pitch, tier });
      }
    });
  } else if (rawTracks.length === 2) {
    const sorted = [...rawTracks].sort((a, b) => b.avgMidi - a.avgMidi);
    sorted.forEach((trk, idx) => {
      const tier = idx === 0 ? 'upper' : 'lower';
      for (const n of trk.trackNotes) {
        const spelled = midiToSpelledNote(n.midi, keyFifths);
        combinedNotes.push({ ...n, pitch: spelled.pitch, tier });
      }
    });
  } else {
    for (const n of rawTracks[0].trackNotes) {
      const spelled = midiToSpelledNote(n.midi, keyFifths);
      combinedNotes.push({ ...n, pitch: spelled.pitch, tier: n.midi < 58 ? 'lower' : 'upper' });
    }
  }

  const trimmed = combinedNotes.sort((a, b) => a.startBeat - b.startBeat).slice(0, 2500);

  return normalizeScore({
    title: trackTitle || fallbackTitle,
    composer: 'MIDI Import',
    keyFifths,
    mode,
    beatsPerMeasure,
    beatType,
    bpm,
    notes: trimmed,
  });
}

export function parseAbcOrNoteText(inputText, defaultKeyFifths = 0, defaultMode = 'major') {
  const text = String(inputText || '').trim();
  if (!text) throw new Error('Enter ABC notation or ABCDEFG note letters first.');

  const looksLikeAbc = /(?:^|\n)\s*[XKMLQT]:/i.test(text);
  if (!looksLikeAbc) {
    return parseFriendlyNoteText(text, defaultKeyFifths, defaultMode);
  }

  let title = 'ABC Transcription';
  let composer = '';
  let keyFifths = clampFifths(defaultKeyFifths);
  let mode = defaultMode;
  let beatsPerMeasure = 4;
  let beatType = 4;
  let defaultUnitBeats = 0.5;
  let bpm = 104;

  const voiceBodies = new Map();
  let currentVoice = '1';
  voiceBodies.set('1', []);

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('%')[0].trim();
    if (!line) continue;
    const headerMatch = line.match(/^([A-Za-z]):\s*(.*)$/);
    if (headerMatch) {
      const field = headerMatch[1].toUpperCase();
      const val = headerMatch[2].trim();
      if (field === 'T' && val) title = val;
      else if (field === 'C' && val) composer = val;
      else if (field === 'M') {
        if (val === 'C') { beatsPerMeasure = 4; beatType = 4; }
        else if (val === 'C|') { beatsPerMeasure = 2; beatType = 2; }
        else {
          const mm = val.match(/^(\d+)\s*\/\s*(\d+)$/);
          if (mm) {
            beatsPerMeasure = Number.parseInt(mm[1], 10);
            beatType = Number.parseInt(mm[2], 10);
          }
        }
      } else if (field === 'L') {
        const lm = val.match(/^(\d+)\s*\/\s*(\d+)$/);
        if (lm) defaultUnitBeats = (Number.parseInt(lm[1], 10) / Number.parseInt(lm[2], 10)) * 4;
      } else if (field === 'Q') {
        const qm = val.match(/(\d+)\s*$/);
        if (qm) bpm = Math.max(40, Math.min(220, Number.parseInt(qm[1], 10)));
      } else if (field === 'K') {
        const cleanKey = val.replace(/\s+/g, '').replace(/major|maj/i, '').replace(/minor|min/i, 'm').toUpperCase();
        if (ABC_KEY_TO_FIFTHS[cleanKey]) [keyFifths, mode] = ABC_KEY_TO_FIFTHS[cleanKey];
      } else if (field === 'V') {
        currentVoice = val.split(/\s+/)[0] || '1';
        if (!voiceBodies.has(currentVoice)) voiceBodies.set(currentVoice, []);
      }
      continue;
    }
    voiceBodies.get(currentVoice).push(line);
  }

  const keyAlterMap = getKeyAlterMap(keyFifths);
  const notes = [];

  let voiceIdx = 0;
  for (const [voiceId, lines] of voiceBodies.entries()) {
    const body = lines.join(' ');
    let tier = 'upper';
    if (/pk|ped|foot|3/i.test(voiceId) || voiceIdx >= 2) tier = 'pedal';
    else if (/lk|lh|left|bass|2/i.test(voiceId) || voiceIdx === 1) tier = 'lower';

    let cursorBeat = 0;
    let measureAcc = new Map();
    const tokenRe = /(\|\:?|\:\||\[[^\]]+\](\d*\/\d*|\d+|\/+)?|(\^{1,2}|_{1,2}|=)?([A-Ga-gzZ])([,']*)(\d*\/\d*|\d+|\/+)?)/g;
    let match;
    while ((match = tokenRe.exec(body)) !== null) {
      const full = match[0];
      if (full.startsWith('|') || full.startsWith(':')) {
        measureAcc = new Map();
        continue;
      }
      if (full.startsWith('[')) {
        const closeIdx = full.indexOf(']');
        const inner = full.slice(1, closeIdx);
        const chordMult = parseAbcDuration(full.slice(closeIdx + 1));
        const innerRe = /(\^{1,2}|_{1,2}|=)?([A-Ga-g])([,']*)(\d*\/\d*|\d+|\/+)?/g;
        let im;
        let firstDur = null;
        while ((im = innerRe.exec(inner)) !== null) {
          const dur = defaultUnitBeats * parseAbcDuration(im[4] || '') * chordMult;
          if (firstDur === null) firstDur = dur;
          const built = resolveAbcNote(im[1], im[2], im[3], keyAlterMap, measureAcc);
          if (built) notes.push({ pitch: built.pitch, startBeat: cursorBeat, durationBeats: dur, tier });
        }
        cursorBeat += firstDur ?? defaultUnitBeats * chordMult;
        continue;
      }

      const dur = defaultUnitBeats * parseAbcDuration(match[6] || '');
      if (match[4] === 'z' || match[4] === 'Z') {
        cursorBeat += dur;
        continue;
      }
      const built = resolveAbcNote(match[3] || '', match[4], match[5] || '', keyAlterMap, measureAcc);
      if (built) notes.push({ pitch: built.pitch, startBeat: cursorBeat, durationBeats: dur, tier });
      cursorBeat += dur;
    }
    voiceIdx += 1;
  }

  if (!notes.length) throw new Error('Could not find playable notes in the ABC text.');

  return normalizeScore({
    title,
    composer: composer || 'ABC Notation',
    keyFifths,
    mode,
    beatsPerMeasure,
    beatType,
    bpm,
    notes,
  });
}

function parseAbcDuration(str) {
  if (!str) return 1;
  if (str === '/') return 0.5;
  if (/^\/+$/.test(str)) return Math.pow(0.5, str.length);
  const slash = str.indexOf('/');
  if (slash === -1) return Math.max(0.125, Number.parseFloat(str) || 1);
  const num = str.slice(0, slash) ? Number.parseFloat(str.slice(0, slash)) : 1;
  const den = str.slice(slash + 1) ? Number.parseFloat(str.slice(slash + 1)) : 2;
  return den > 0 ? num / den : 1;
}

function resolveAbcNote(accToken, letterToken, octToken, keyAlterMap, measureAcc) {
  const isLower = letterToken === letterToken.toLowerCase();
  const letter = letterToken.toUpperCase();
  let octave = isLower ? 5 : 4;
  for (const ch of octToken) {
    if (ch === "'") octave += 1;
    else if (ch === ',') octave -= 1;
  }
  const mapKey = `${letter}${octave}`;
  let alter;
  if (accToken) {
    if (accToken === '^^') alter = 2;
    else if (accToken === '^') alter = 1;
    else if (accToken === '__') alter = -2;
    else if (accToken === '_') alter = -1;
    else alter = 0;
    measureAcc.set(mapKey, alter);
  } else if (measureAcc.has(mapKey)) {
    alter = measureAcc.get(mapKey);
  } else {
    alter = keyAlterMap[letter] || 0;
  }

  const midi = pitchPartsToMidi(letter, alter, octave);
  if (midi < 21 || midi > 108) return null;
  return { pitch: `${letter}${alterToAscii(alter)}${octave}`, midi };
}

function parseFriendlyNoteText(text, keyFifths, mode) {
  const keyAlterMap = getKeyAlterMap(keyFifths);
  const notes = [];
  const cursors = { upper: 0, lower: 0, pedal: 0 };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let tier = 'upper';
    let content = line;
    if (/^(PK|PED|PEDAL|FOOT)\s*:/i.test(line)) {
      tier = 'pedal';
      content = line.replace(/^(PK|PED|PEDAL|FOOT)\s*:/i, '').trim();
    } else if (/^(LK|LH|LEFT|LOWER|BASS)\s*:/i.test(line)) {
      tier = 'lower';
      content = line.replace(/^(LK|LH|LEFT|LOWER|BASS)\s*:/i, '').trim();
    } else if (/^(UK|RH|RIGHT|UPPER|TREBLE)\s*:/i.test(line)) {
      tier = 'upper';
      content = line.replace(/^(UK|RH|RIGHT|UPPER|TREBLE)\s*:/i, '').trim();
    }

    let cursor = cursors[tier];
    let measureAcc = new Map();

    for (const tok of content.split(/\s+/)) {
      if (tok === '|' || tok === '||') {
        measureAcc = new Map();
        continue;
      }
      if (/^(R|REST)(?::([\d.]+))?$/i.test(tok)) {
        const rm = tok.match(/:([\d.]+)$/);
        cursor += rm ? Number.parseFloat(rm[1]) : 1;
        continue;
      }
      let dur = 1;
      let body = tok;
      const durMatch = tok.match(/:([\d.]+)$/);
      if (durMatch) {
        dur = Math.max(0.25, Math.min(8, Number.parseFloat(durMatch[1]) || 1));
        body = tok.slice(0, durMatch.index);
      }

      const defaultOctave = tier === 'pedal' ? 2 : tier === 'lower' ? 3 : 4;
      let addedAny = false;

      for (const rawPart of body.replace(/^\[|\]$/g, '').split('+')) {
        const m = rawPart.trim().match(/^([A-Ga-g])(#|b|♯|♭|=|♮)?(\d)?$/);
        if (!m) continue;
        const letter = m[1].toUpperCase();
        const explicitAcc = m[2] || '';
        const octave = m[3] ? Number.parseInt(m[3], 10) : defaultOctave;
        const mapKey = `${letter}${octave}`;

        let alter;
        if (explicitAcc === '#' || explicitAcc === '♯') {
          alter = 1;
          measureAcc.set(mapKey, alter);
        } else if (explicitAcc === 'b' || explicitAcc === '♭') {
          alter = -1;
          measureAcc.set(mapKey, alter);
        } else if (explicitAcc === '=' || explicitAcc === '♮') {
          alter = 0;
          measureAcc.set(mapKey, alter);
        } else if (measureAcc.has(mapKey)) {
          alter = measureAcc.get(mapKey);
        } else {
          alter = keyAlterMap[letter] || 0;
        }

        const parsed = parsePitchString(`${letter}${alterToAscii(alter)}${octave}`);
        if (parsed) {
          notes.push({ pitch: parsed.pitch, startBeat: cursor, durationBeats: dur, tier });
          addedAny = true;
        }
      }

      if (addedAny) cursor += dur;
    }

    cursors[tier] = cursor;
  }

  if (!notes.length) {
    throw new Error('No recognizable notes found. Try "UK: F#5 E5 | D5:2" or ABC notation.');
  }

  return normalizeScore({
    title: 'Quick Note Transcription',
    composer: 'Custom Input',
    keyFifths,
    mode,
    beatsPerMeasure: 4,
    beatType: 4,
    bpm: 100,
    notes,
  });
}
