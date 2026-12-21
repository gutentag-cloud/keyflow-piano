/**
 * KeyFlow v2 — Electone (UK / LK / PK) & Piano Studio Controller
 * Minimal button-free editorial UI, animated hand & foot fingering guide,
 * pure typographic ABCDEFG transcription, zero innerHTML, zero photo uploads.
 */

import {
  KEY_SIGNATURES,
  getKeySignatureInfo,
  formatNoteLabel,
  normalizeScore,
  changeScoreKeySignature,
  exportScoreAsText,
  midiToSpelledNote,
} from './musicTheory.js';
import { fingerToSuperscript } from './fingering.js';
import { computeExpressiveVelocity, getDynamicAtBeat } from './dynamics.js';
import { BUILTIN_SONGS } from './songs.js';
import { LIBRARY_CATALOG } from './libraryCatalog.js';
import { parseMusicXML, parseMIDI, parseAbcOrNoteText } from './parsers.js';
import { exportScoreToMidiBytes, triggerMidiDownload } from './midiExport.js';
import { convertSheetInBrowser } from './browserOmr.js';
import { PianoAudioEngine } from './audioEngine.js';
import { GrandStaffRenderer } from './staffRenderer.js';
import { FallingNotesStage } from './fallingNotes.js';

const QWERTY_OFFSETS = [
  ['KeyA', 'A', 0], ['KeyW', 'W', 1], ['KeyS', 'S', 2], ['KeyE', 'E', 3],
  ['KeyD', 'D', 4], ['KeyF', 'F', 5], ['KeyT', 'T', 6], ['KeyG', 'G', 7],
  ['KeyY', 'Y', 8], ['KeyH', 'H', 9], ['KeyU', 'U', 10], ['KeyJ', 'J', 11],
  ['KeyK', 'K', 12], ['KeyO', 'O', 13], ['KeyL', 'L', 14], ['KeyP', 'P', 15],
  ['Semicolon', ';', 16], ['Quote', "'", 17],
];

const SAMPLE_ELECTONE_ABC = `X:1
T:Minuet in G (Electone Trio)
C:Key-Signature Demo
M:3/4
L:1/8
Q:1/4=108
K:G
V:1
d2 GABc | d2 G2 G2 | e2 cdef | g2 G2 G2 |
V:2
[G,2B,2] A,2 | B,6 | C6 | B,6 |
V:3
G,,6 | G,,6 | C,6 | G,,6 |`;

const state = {
  songs: [...BUILTIN_SONGS],
  score: BUILTIN_SONGS[0],
  undoStack: [],

  instrument: 'electone', // 'electone' | 'piano'
  isPlaying: false,
  currentBeat: 0,
  speed: 1.0,
  practiceMode: 'watch',  // 'watch' | 'wait' | 'follow'
  handMode: 'all',        // 'all' | 'upper' | 'lower' | 'pedal'
  loopEnabled: false,
  loopStartBar: 1,
  loopEndBar: 4,
  dsTaken: false,
  codaEntered: false,
  metronomeEnabled: false,
  // Hardware-clock Web Audio lookahead scheduler (eliminates rAF audio jitter!)
  schedulerTimer: null,
  audioAnchorTime: 0,
  audioAnchorBeat: 0,
  schedBeat: 0,
  schedAnchorTime: 0,
  schedAnchorBeat: 0,
  schedDsTaken: false,
  schedCodaEntered: false,
  schedLastMetroBeat: -1,
  schedTriggeredIds: new Set(),
  pendingJumpFlips: [],
  pendingVisualEvents: [],

  showStaffLetters: true,
  showFingers: true,
  showCat: true,
  editMode: false,
  notationStyle: 'letter',
  showOctaves: true,
  baseOctave: 4,

  lastFrameMs: 0,
  triggeredIds: new Set(),
  satisfiedWaitIds: new Set(),
  waitingNotes: [],
  lastMetroBeat: -1,
  pressedCodes: new Set(),
  scoredIds: new Set(),
  hits: 0,
  totalChecked: 0,
  streak: 0,
  midiConnectedCount: 0,
  csrfToken: null,
  lastPdfFile: null,
  pendingPdfResult: null,
};

const els = {
  songSelect: document.getElementById('songSelect'),
  keyBadge: document.getElementById('keyBadge'),
  instrumentSwitch: document.getElementById('instrumentSwitch'),
  openImportBtn: document.getElementById('openImportBtn'),
  menuTriggerBtn: document.getElementById('menuTriggerBtn'),
  studioMenu: document.getElementById('studioMenu'),

  voiceSelect: document.getElementById('voiceSelect'),
  toggleCatCompanion: document.getElementById('toggleCatCompanion'),
  toggleFingers: document.getElementById('toggleFingers'),
  toggleStaffLetters: document.getElementById('toggleStaffLetters'),
  toggleSolfege: document.getElementById('toggleSolfege'),
  toggleOctaves: document.getElementById('toggleOctaves'),
  toggleEditMode: document.getElementById('toggleEditMode'),
  openLibraryBtn: document.getElementById('openLibraryBtn'),
  openKeyMenuBtn: document.getElementById('openKeyMenuBtn'),
  exportMidiBtn: document.getElementById('exportMidiBtn'),
  copyAbcdefgBtn: document.getElementById('copyAbcdefgBtn'),
  downloadTxtBtn: document.getElementById('downloadTxtBtn'),

  songNote: document.getElementById('songNote'),
  editHintBar: document.getElementById('editHintBar'),
  editDurationSelect: document.getElementById('editDurationSelect'),
  undoEditBtn: document.getElementById('undoEditBtn'),
  clearScoreBtn: document.getElementById('clearScoreBtn'),
  scoreViewSwitch: document.getElementById('scoreViewSwitch'),
  scoreWorkspace: document.getElementById('scoreWorkspace'),
  staffContainer: document.getElementById('staffContainer'),
  abcdefgContainer: document.getElementById('abcdefgContainer'),

  pianoStageCanvas: document.getElementById('pianoStageCanvas'),
  hudStatus: document.getElementById('hudStatus'),
  hudWaitPrompt: document.getElementById('hudWaitPrompt'),
  hudStats: document.getElementById('hudStats'),
  midiStatus: document.getElementById('midiStatus'),
  octDown: document.getElementById('octDown'),
  octUp: document.getElementById('octUp'),

  restartBtn: document.getElementById('restartBtn'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  playPauseGlyph: document.getElementById('playPauseGlyph'),
  brandCat: document.getElementById('brandCat'),
  dynamicBadge: document.getElementById('dynamicBadge'),
  dynamicText: document.getElementById('dynamicText'),
  seekSlider: document.getElementById('seekSlider'),
  barCounter: document.getElementById('barCounter'),
  bpmReadout: document.getElementById('bpmReadout'),
  speedSlider: document.getElementById('speedSlider'),
  speedValueLabel: document.getElementById('speedValueLabel'),
  practiceModeGroup: document.getElementById('practiceModeGroup'),
  handModeGroup: document.getElementById('handModeGroup'),
  fingersChip: document.getElementById('fingersChip'),
  loopChip: document.getElementById('loopChip'),
  loopRangeInline: document.getElementById('loopRangeInline'),
  loopStartInput: document.getElementById('loopStartInput'),
  loopEndInput: document.getElementById('loopEndInput'),
  metroChip: document.getElementById('metroChip'),
  volumeSlider: document.getElementById('volumeSlider'),

  importModal: document.getElementById('importModal'),
  closeImportBtn: document.getElementById('closeImportBtn'),
  pdfKeySelect: document.getElementById('pdfKeySelect'),
  pdfTimeSelect: document.getElementById('pdfTimeSelect'),
  pdfBpmInput: document.getElementById('pdfBpmInput'),
  pdfPagesSelect: document.getElementById('pdfPagesSelect'),
  pdfDropzone: document.getElementById('pdfDropzone'),
  pdfFileInput: document.getElementById('pdfFileInput'),
  pdfDropTitle: document.getElementById('pdfDropTitle'),
  pdfResultWrap: document.getElementById('pdfResultWrap'),
  pdfResultSummary: document.getElementById('pdfResultSummary'),
  pdfResultSub: document.getElementById('pdfResultSub'),
  pdfDownloadXmlBtn: document.getElementById('pdfDownloadXmlBtn'),
  pdfDownloadMidiBtn: document.getElementById('pdfDownloadMidiBtn'),
  pdfLoadBtn: document.getElementById('pdfLoadBtn'),
  pdfPreviewImg: document.getElementById('pdfPreviewImg'),
  textKeySelect: document.getElementById('textKeySelect'),
  loadSampleAbcBtn: document.getElementById('loadSampleAbcBtn'),
  abcTextarea: document.getElementById('abcTextarea'),
  parseTextBtn: document.getElementById('parseTextBtn'),
  scoreFileInput: document.getElementById('scoreFileInput'),

  keyModal: document.getElementById('keyModal'),
  closeKeyModalBtn: document.getElementById('closeKeyModalBtn'),
  targetKeySelect: document.getElementById('targetKeySelect'),
  targetKeyDetail: document.getElementById('targetKeyDetail'),
  keyTransformMode: document.getElementById('keyTransformMode'),
  applyKeyChangeBtn: document.getElementById('applyKeyChangeBtn'),
  libraryModal: document.getElementById('libraryModal'),
  closeLibraryModalBtn: document.getElementById('closeLibraryModalBtn'),
  librarySearchInput: document.getElementById('librarySearchInput'),
  libraryCatBar: document.getElementById('libraryCatBar'),
  libraryList: document.getElementById('libraryList'),
  libraryCountLabel: document.getElementById('libraryCountLabel'),
  toastRegion: document.getElementById('toastRegion'),
};

const audio = new PianoAudioEngine();

const staffRenderer = new GrandStaffRenderer(els.staffContainer, {
  onNoteClick: (note) => {
    if (note.isSeekOnly) {
      seekToBeat(note.startBeat);
      return;
    }
    audio.playNote(note.midi, { durationSec: Math.min(1.1, note.durationBeats * 0.45), tier: note.tier });
    stage.spawnSparks(note.midi, note.tier);
    seekToBeat(note.startBeat);
  },
  onStaffAddNote: ({ pitch, startBeat, tier, resolved }) => {
    pushUndo();
    const durationBeats = Number.parseFloat(els.editDurationSelect.value) || 1;
    state.score = normalizeScore({
      ...state.score,
      notes: [...state.score.notes, { pitch, startBeat, durationBeats, tier }],
      skipAutoPedal: true,
    });
    audio.playNote(resolved.midi, { durationSec: 0.5, tier });
    stage.spawnSparks(resolved.midi, tier);
    refreshScoreViews();
    const ks = resolved.accidentalSource === 'key-sig' ? ' · key sig' : '';
    showToast(`Added ${formatNoteLabel(resolved, { showOctave: true })}${ks}`, 'success');
  },
  onNoteDelete: (note) => {
    pushUndo();
    state.score = normalizeScore({
      ...state.score,
      notes: state.score.notes.filter((n) => n.id !== note.id),
      skipAutoPedal: true,
    });
    refreshScoreViews();
  },
});

const stage = new FallingNotesStage(els.pianoStageCanvas, {
  onUserKeyDown: (midi, tier) => handleUserNoteOn(midi, tier || 'upper', 'ptr'),
  onUserKeyUp: (midi, tier) => handleUserNoteOff(midi, tier || 'upper', 'ptr'),
});

const noteTokEls = new Map();
const measureRowEls = new Map();
let lastBarIdx = -1;
let prevActiveToks = new Set();

function showToast(msg, variant = 'info') {
  const t = document.createElement('div');
  t.className = `toast${variant === 'error' ? ' is-error' : variant === 'success' ? ' is-success' : ''}`;
  t.textContent = msg;
  els.toastRegion.appendChild(t);
  window.setTimeout(() => t.remove(), 3400);
}

function populateKeySelect(sel, selected = 0) {
  sel.replaceChildren();
  for (const ks of KEY_SIGNATURES) {
    const opt = document.createElement('option');
    opt.value = String(ks.fifths);
    const info = getKeySignatureInfo(ks.fifths, 'major');
    const detail = info.alteredLetters.length ? info.alteredLetters.join(', ') : 'Natural';
    opt.textContent = `${ks.short} · ${detail}`;
    if (ks.fifths === selected) opt.selected = true;
    sel.appendChild(opt);
  }
}

function getSongCategory(song) {
  const id = String(song.id || '').toLowerCase();
  const comp = String(song.composer || '').toLowerCase();
  if (id.startsWith('pdf-') || id.startsWith('import-') || id.startsWith('pulse') || id.startsWith('summer')) {
    return 'Featured & Studies';
  }
  if (comp.includes('bach') || comp.includes('pachelbel') || comp.includes('petzold')) return 'Baroque';
  if (comp.includes('mozart') || comp.includes('beethoven')) return 'Classical';
  if (comp.includes('chopin') || comp.includes('brahms') || comp.includes('schumann') || comp.includes('tchaikovsky')) return 'Romantic';
  if (comp.includes('debussy') || comp.includes('satie')) return 'Impressionist & Modern';
  if (comp.includes('joplin')) return 'Ragtime';
  return 'Imported & Custom';
}

const libraryCache = new Map();
const catalogById = new Map(LIBRARY_CATALOG.map((e) => [e.id, e]));

async function selectSongById(id) {
  const eager = state.songs.find((x) => x.id === id);
  if (eager) {
    loadScore(eager);
    return;
  }
  if (libraryCache.has(id)) {
    loadScore(libraryCache.get(id));
    return;
  }
  if (!catalogById.has(id) || !/^[a-z0-9-]+$/.test(id)) return;
  try {
    els.hudStatus.textContent = 'Loading score…';
    const res = await fetch(`./data/library/${encodeURIComponent(id)}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const notes = [
      ...(data.upper || []).map(([midi, startBeat, durationBeats]) => ({ midi, startBeat, durationBeats, tier: 'upper' })),
      ...(data.lower || []).map(([midi, startBeat, durationBeats]) => ({ midi, startBeat, durationBeats, tier: 'lower' })),
    ];
    const hydrated = normalizeScore({ ...data, notes });
    libraryCache.set(id, hydrated);
    loadScore(hydrated);
  } catch (err) {
    showToast(`Could not load score: ${err.message || 'network error'}`, 'error');
    updateHud();
  }
}

function populateSongSelect() {
  els.songSelect.replaceChildren();
  const order = ['Featured & Studies', 'Imported & Custom', 'Baroque', 'Classical', 'Romantic', 'Impressionist & Modern', 'Ragtime'];
  const groups = new Map();
  const add = (cat, song) => {
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(song);
  };
  const seenIds = new Set();
  for (const song of state.songs) {
    seenIds.add(song.id);
    add(getSongCategory(song), song);
  }
  for (const entry of LIBRARY_CATALOG) {
    if (seenIds.has(entry.id)) continue;
    add(entry.category || getSongCategory(entry), entry);
  }
  const totalCount = seenIds.size + LIBRARY_CATALOG.filter((e) => !seenIds.has(e.id)).length;
  els.songSelect.title = `${totalCount} songs — click to browse or type to jump`;
  for (const cat of order) {
    const items = groups.get(cat);
    if (!items?.length) continue;
    const og = document.createElement('optgroup');
    og.label = `${cat} (${items.length})`;
    for (const song of items) {
      const opt = document.createElement('option');
      opt.value = song.id;
      const ks = getKeySignatureInfo(song.keyFifths, song.mode);
      opt.textContent = `${song.title} (${ks.shortName})`;
      if (song.id === state.score.id) opt.selected = true;
      og.appendChild(opt);
    }
    els.songSelect.appendChild(og);
  }
}

function updateKeyBindingsDisplay() {
  const baseMidi = (state.baseOctave + 1) * 12;
  const map = new Map();
  for (const [, label, off] of QWERTY_OFFSETS) map.set(baseMidi + off, label);
  stage.setKeyBindings(map);
  const top = midiToSpelledNote(baseMidi + 17, state.score.keyFifths);
  if (state.midiConnectedCount > 0) {
    els.midiStatus.textContent = `MIDI (${state.midiConnectedCount}) · C${state.baseOctave}–${top.display}`;
  } else {
    els.midiStatus.textContent = `Keys C${state.baseOctave}–${top.display}`;
  }
}

function syncHandFilterLabels() {
  const isEl = state.instrument === 'electone';
  const labels = isEl
    ? [['all', 'All'], ['upper', 'UK'], ['lower', 'LK'], ['pedal', 'PK']]
    : [['all', 'All'], ['upper', 'RH'], ['lower', 'LH']];

  if (!isEl && state.handMode === 'pedal') state.handMode = 'all';

  els.handModeGroup.replaceChildren();
  for (const [val, txt] of labels) {
    const sp = document.createElement('span');
    sp.className = `seg-opt${state.handMode === val ? ' is-active' : ''}`;
    sp.dataset.hand = val;
    sp.setAttribute('role', 'button');
    sp.tabIndex = 0;
    sp.textContent = txt;
    sp.addEventListener('click', () => {
      state.handMode = val;
      syncHandFilterLabels();
      stage.setOptions({ handMode: state.handMode });
    });
    els.handModeGroup.appendChild(sp);
  }
}

function loadScore(score, addToLib = false) {
  stopPlayback();
  state.score = normalizeScore({ ...score, skipAutoPedal: score.skipAutoPedal ?? false });
  state.undoStack = [];
  if (addToLib && !state.songs.some((s) => s.id === state.score.id)) {
    state.songs.unshift(state.score);
  }
  populateSongSelect();
  state.currentBeat = 0;
  state.dsTaken = false;
  state.codaEntered = false;
  state.triggeredIds.clear();
  state.satisfiedWaitIds.clear();
  state.scoredIds.clear();
  state.waitingNotes = [];
  state.hits = 0;
  state.totalChecked = 0;
  state.streak = 0;
  state.loopStartBar = 1;
  state.loopEndBar = Math.min(4, state.score.totalMeasures);
  els.loopStartInput.max = String(state.score.totalMeasures);
  els.loopEndInput.max = String(state.score.totalMeasures);
  els.loopStartInput.value = String(state.loopStartBar);
  els.loopEndInput.value = String(state.loopEndBar);

  refreshScoreViews();
  els.abcdefgContainer.scrollTop = 0;
  els.staffContainer.scrollLeft = 0;
  updateTimelineCounter();
  updateHud();
}

function refreshScoreViews() {
  const score = state.score;
  const ki = getKeySignatureInfo(score.keyFifths, score.mode);
  const accTag = ki.accidentalCount > 0 ? `${ki.accidentalCount}${ki.accidentalType === 'sharp' ? '♯' : '♭'}` : '0♯/♭';
  els.keyBadge.textContent = `${ki.shortName} · ${accTag}`;
  els.keyBadge.title = `${ki.displayName}: ${ki.alteredLetters.length ? ki.alteredLetters.join(', ') : 'No sharps or flats'} — click to change`;
  els.songNote.textContent = score.note || `${score.composer || ''} · ${score.beatsPerMeasure}/${score.beatType}`;

  els.seekSlider.max = String(Math.max(1, score.totalBeats));
  els.seekSlider.value = String(state.currentBeat);
  updateTempoReadout();

  audio.setInstrument(state.instrument);
  stage.setInstrument(state.instrument);
  stage.setScore(score);
  stage.setOptions({
    notationStyle: state.notationStyle,
    handMode: state.handMode,
    showFingers: state.showFingers,
    loopRange: getLoopRange(),
  });

  staffRenderer.setOptions({
    instrument: state.instrument,
    editMode: state.editMode,
    notationStyle: state.notationStyle,
    showNoteLabels: state.showStaffLetters,
    showOctaves: state.showOctaves,
    showFingers: state.showFingers,
  });
  staffRenderer.render(score);

  updateKeyBindingsDisplay();
  renderAbcdefgEditorial();
}

/**
 * Pure, calm, button-free typographic ABCDEFG measure rows!
 * Click any bar number to jump/play; click any note letter to audition & jump.
 */
function renderAbcdefgEditorial() {
  const score = state.score;
  const isEl = state.instrument === 'electone';
  els.abcdefgContainer.replaceChildren();
  noteTokEls.clear();
  measureRowEls.clear();
  prevActiveToks.clear();
  lastBarIdx = -1;

  for (let m = 0; m < score.totalMeasures; m += 1) {
    const mNotes = score.notes.filter((n) => n.measureIndex === m);
    const row = document.createElement('div');
    row.className = 'measure-row';

    const idx = document.createElement('span');
    idx.className = 'bar-idx';
    idx.textContent = String(m + 1).padStart(2, '0');
    idx.title = `Jump to bar ${m + 1}`;
    idx.addEventListener('click', () => {
      seekToBeat(m * score.beatsPerMeasure);
      if (!state.isPlaying) togglePlay();
    });
    row.appendChild(idx);

    const lines = document.createElement('div');
    lines.className = 'tier-lines';

    const ds = score.dsAlCoda;
    const barStart = m * score.beatsPerMeasure;
    const barEnd = (m + 1) * score.beatsPerMeasure;
    const barMarks = [];
    if (ds) {
      if (m === ds.segnoMeasure) barMarks.push({ text: '§ Segno', cls: 'bar-form-mark' });
      if (m === ds.codaMeasure) barMarks.push({ text: '⊕ Coda', cls: 'bar-form-mark' });
      if (m === ds.toCodaMeasure) barMarks.push({ text: 'To Coda ⊕', cls: 'bar-form-mark' });
      if (m === ds.dsMeasure) barMarks.push({ text: 'D.S. al Coda', cls: 'bar-form-mark' });
    }
    const barDyns = (score.dynamics || []).filter((d) => d.beat >= barStart - 0.01 && d.beat < barEnd - 0.01);
    for (const d of barDyns) barMarks.push({ text: d.mark, cls: 'bar-dyn-mark' });
    const barHairs = (score.hairpins || []).filter((h) => h.startBeat >= barStart - 0.01 && h.startBeat < barEnd - 0.01);
    for (const h of barHairs) barMarks.push({ text: h.text || (h.type === 'dim' ? 'dim. >' : 'cresc. <'), cls: 'bar-dyn-hair' });
    if (barMarks.length) {
      const wrap = document.createElement('div');
      wrap.className = 'bar-meta-marks';
      for (const bm of barMarks) {
        const sp = document.createElement('span');
        sp.className = bm.cls;
        sp.textContent = bm.text;
        wrap.appendChild(sp);
      }
      lines.appendChild(wrap);
    }

    if (isEl) {
      const uk = mNotes.filter((n) => n.tier === 'upper');
      const lk = mNotes.filter((n) => n.tier === 'lower');
      const pk = mNotes.filter((n) => n.tier === 'pedal');
      if (uk.length) lines.appendChild(buildTierTextLine('UK', 'uk', uk));
      if (lk.length) lines.appendChild(buildTierTextLine('LK', 'lk', lk));
      if (pk.length) lines.appendChild(buildTierTextLine('PK', 'pk', pk));
    } else {
      // Pure 2-hand Piano mode: strictly exclude Electone pedalboard notes!
      const rh = mNotes.filter((n) => n.tier === 'upper');
      const lh = mNotes.filter((n) => n.tier === 'lower');
      if (rh.length) lines.appendChild(buildTierTextLine('RH', 'uk', rh));
      if (lh.length) lines.appendChild(buildTierTextLine('LH', 'lk', lh));
    }

    row.appendChild(lines);
    els.abcdefgContainer.appendChild(row);
    measureRowEls.set(m, row);
  }
}

function buildTierTextLine(label, cls, notes) {
  const line = document.createElement('div');
  line.className = 'tier-line';

  const tag = document.createElement('span');
  tag.className = `tier-dot-label tier-dot-${cls}`;
  tag.textContent = label;
  line.appendChild(tag);

  const flow = document.createElement('div');
  flow.className = 'note-flow';

  for (const n of notes) {
    const tok = document.createElement('span');
    tok.className = `note-tok${n.fromKeySig ? ' is-key-sig' : ''}`;
    tok.textContent = formatNoteLabel(n, { showOctave: state.showOctaves, notationStyle: state.notationStyle });
    if (state.showFingers && n.finger) {
      const sup = document.createElement('span');
      sup.className = 'finger-sup';
      sup.textContent = fingerToSuperscript(n.finger);
      tok.appendChild(sup);
    }
    tok.title = `${n.display}${n.fromKeySig ? ' (key sig)' : ''}${n.finger ? ` · ${n.tier === 'pedal' ? n.finger : `finger ${n.finger}`}` : ''}`;
    tok.addEventListener('click', () => {
      audio.playNote(n.midi, { durationSec: Math.min(1.0, n.durationBeats * 0.45), tier: n.tier });
      stage.spawnSparks(n.midi, n.tier);
      seekToBeat(n.startBeat);
    });
    flow.appendChild(tok);
    noteTokEls.set(n.id, tok);
  }

  line.appendChild(flow);
  return line;
}

function pushUndo() {
  state.undoStack.push(JSON.stringify(state.score));
  if (state.undoStack.length > 30) state.undoStack.shift();
}

function getLoopRange() {
  if (!state.loopEnabled || !state.score) return null;
  const s = Math.max(1, Math.min(state.score.totalMeasures, state.loopStartBar));
  const e = Math.max(s, Math.min(state.score.totalMeasures, state.loopEndBar));
  return { startBeat: (s - 1) * state.score.beatsPerMeasure, endBeat: e * state.score.beatsPerMeasure };
}

function updateTempoReadout() {
  els.bpmReadout.textContent = `${Math.round(state.score.bpm * state.speed)} BPM`;
  els.speedValueLabel.textContent = `${state.speed.toFixed(2)}×`;
}

function isNoteInInstrument(note) {
  return state.instrument === 'electone' || note.tier !== 'pedal';
}

function isTierPracticed(tier) {
  if (state.instrument === 'piano' && tier === 'pedal') return false;
  if (state.handMode === 'all') return true;
  return state.handMode === tier;
}

function seekToBeat(beat, opts = {}) {
  state.currentBeat = Math.max(0, Math.min(state.score.totalBeats, beat));
  if (!opts.keepDs) {
    const ds = state.score?.dsAlCoda;
    const codaBeat = ds ? ds.codaMeasure * (state.score.beatsPerMeasure || 4) : Infinity;
    if (ds && state.currentBeat >= codaBeat - 0.01) {
      state.dsTaken = true;
      state.codaEntered = true;
    } else {
      state.dsTaken = false;
      state.codaEntered = false;
    }
  }
  state.triggeredIds.clear();
  state.schedTriggeredIds.clear();
  state.pendingJumpFlips = [];
  state.pendingVisualEvents = [];
  state.satisfiedWaitIds.clear();
  state.waitingNotes = [];
  state.lastMetroBeat = Math.floor(state.currentBeat) - 1;
  state.schedLastMetroBeat = Math.floor(state.currentBeat) - 1;
  if (!opts.keepDs) {
    state.schedDsTaken = state.dsTaken;
    state.schedCodaEntered = state.codaEntered;
  }
  if (audio.ctx) {
    state.audioAnchorBeat = state.currentBeat;
    state.audioAnchorTime = audio.ctx.currentTime;
    state.schedAnchorBeat = state.currentBeat;
    state.schedAnchorTime = audio.ctx.currentTime;
    state.schedBeat = state.currentBeat;
    if (state.isPlaying && !opts.keepAudio) {
      audio.stopAll();
    }
    if (state.isPlaying && state.practiceMode !== 'wait' && !opts.keepDs) {
      scheduleAudioAhead();
    }
  }
  stage.waitingNotes = [];
  els.seekSlider.value = String(state.currentBeat);
  updateTimelineCounter();
}

function stopAudioScheduler() {
  if (state.schedulerTimer !== null) {
    clearInterval(state.schedulerTimer);
    state.schedulerTimer = null;
  }
}

function startAudioScheduler() {
  stopAudioScheduler();
  const ctx = audio.ensureContext();
  state.audioAnchorBeat = state.currentBeat;
  state.audioAnchorTime = ctx.currentTime;
  state.schedAnchorBeat = state.currentBeat;
  state.schedAnchorTime = ctx.currentTime;
  state.schedBeat = state.currentBeat;
  state.schedDsTaken = state.dsTaken;
  state.schedCodaEntered = state.codaEntered;
  state.schedLastMetroBeat = Math.floor(state.currentBeat) - 1;
  state.schedTriggeredIds.clear();
  state.pendingJumpFlips = [];
  state.pendingVisualEvents = [];
  // Immediately schedule opening window so Beat 1 starts with sub-millisecond accuracy
  scheduleAudioAhead();
  state.schedulerTimer = setInterval(scheduleAudioAhead, 20);
}

function reanchorAudioSpeed() {
  if (!state.isPlaying || !audio.ctx) return;
  const nowSec = audio.ctx.currentTime;
  state.audioAnchorBeat = state.currentBeat;
  state.audioAnchorTime = nowSec;
  state.schedAnchorBeat = state.currentBeat;
  state.schedAnchorTime = nowSec;
  state.schedBeat = state.currentBeat;
  state.schedDsTaken = state.dsTaken;
  state.schedCodaEntered = state.codaEntered;
  state.pendingJumpFlips = [];
}

function updateTimelineCounter() {
  const bar = Math.min(state.score.totalMeasures, Math.floor(state.currentBeat / state.score.beatsPerMeasure) + 1);
  const tag = state.score?.dsAlCoda
    ? (state.codaEntered ? ' · Coda' : state.dsTaken ? ' · D.S.' : '')
    : '';
  els.barCounter.textContent = `${bar} / ${state.score.totalMeasures}${tag}`;
}

function stopPlayback() {
  state.isPlaying = false;
  stopAudioScheduler();
  state.pendingJumpFlips = [];
  state.pendingVisualEvents = [];
  if (els.playPauseGlyph) els.playPauseGlyph.textContent = '▶';
  els.playPauseBtn.classList.remove('is-playing');
  els.playPauseBtn.setAttribute('aria-label', 'Play');
  els.brandCat?.classList.remove('is-playing');
  audio.stopAll();
  stage.activeAuto.upper.clear();
  stage.activeAuto.lower.clear();
  stage.activeAuto.pedal.clear();
  stage.waitingNotes = [];
  state.waitingNotes = [];
  updateHud();
}

async function togglePlay() {
  audio.ensureContext();
  if (state.isPlaying) {
    stopPlayback();
    return;
  }
  // Ensure the real Salamander Yamaha C5 Concert Grand samples are ready for the very first note
  if (!audio.samplesReady && audio.samplesPromise) {
    els.hudStatus.textContent = 'Loading Concert Grand…';
    await Promise.race([audio.samplesPromise, new Promise((r) => setTimeout(r, 900))]);
  }
  const loop = getLoopRange();
  if (loop && (state.currentBeat < loop.startBeat || state.currentBeat >= loop.endBeat)) {
    seekToBeat(loop.startBeat);
  } else if (state.currentBeat >= state.score.totalBeats - 0.05) {
    seekToBeat(0);
  }
  state.isPlaying = true;
  state.lastFrameMs = performance.now();
  startAudioScheduler();
  if (els.playPauseGlyph) els.playPauseGlyph.textContent = '⏸';
  els.playPauseBtn.classList.add('is-playing');
  els.playPauseBtn.setAttribute('aria-label', 'Pause');
  els.brandCat?.classList.add('is-playing');
  updateHud();
}

function updateHud() {
  if (!state.isPlaying) {
    els.hudStatus.textContent =
      state.practiceMode === 'wait' ? 'Wait Mode — Space to start'
        : state.practiceMode === 'follow' ? 'Play Along — Space to start'
          : 'Ready — Space to play';
    els.hudWaitPrompt.classList.add('hidden');
  } else if (state.practiceMode === 'watch') {
    els.hudStatus.textContent = `${state.instrument === 'electone' ? 'Electone' : 'Piano'} · ${state.speed.toFixed(2)}×`;
    els.hudWaitPrompt.classList.add('hidden');
  } else if (state.practiceMode === 'wait') {
    els.hudStatus.textContent = 'Wait Mode';
    if (state.waitingNotes.length) {
      const txt = state.waitingNotes
        .slice(0, 4)
        .map((n) => `${formatNoteLabel(n, { showOctave: true, notationStyle: state.notationStyle })}${n.finger && n.tier !== 'pedal' ? `(${n.finger})` : ''}`)
        .join(' + ');
      els.hudWaitPrompt.textContent = `Play ${txt}`;
      els.hudWaitPrompt.classList.remove('hidden');
    } else {
      els.hudWaitPrompt.classList.add('hidden');
    }
  } else {
    els.hudStatus.textContent = `Play Along · ${state.speed.toFixed(2)}×`;
    els.hudWaitPrompt.classList.add('hidden');
  }

  if (state.practiceMode === 'follow' && state.totalChecked > 0) {
    els.hudStats.textContent = `${Math.round((state.hits / state.totalChecked) * 100)}% · ${state.streak} streak`;
    els.hudStats.classList.remove('hidden');
  } else {
    els.hudStats.classList.add('hidden');
  }
}

function handleUserNoteOn(midi, tier = 'upper', src = 'kbd') {
  audio.ensureContext();
  audio.playNote(midi, { durationSec: null, velocity: 0.85, voiceKey: `${src}:${tier}:${midi}`, tier });
  stage.activeUserMidis.set(midi, tier);
  stage.spawnSparks(midi, 'user');

  if (state.isPlaying && state.practiceMode === 'wait' && state.waitingNotes.length) {
    let matched = false;
    for (const wn of state.waitingNotes) {
      if (wn.midi === midi && !state.satisfiedWaitIds.has(wn.id)) {
        state.satisfiedWaitIds.add(wn.id);
        matched = true;
      }
    }
    stage.flashKeyFeedback(midi, matched ? 'perfect' : 'miss', tier);
    if (matched) {
      state.waitingNotes = state.waitingNotes.filter((n) => !state.satisfiedWaitIds.has(n.id));
      stage.waitingNotes = state.waitingNotes;
      updateHud();
    }
  }

  if (state.isPlaying && state.practiceMode === 'follow') {
    let best = null;
    let bestDist = Infinity;
    for (const n of state.score.notes) {
      if (!isNoteInInstrument(n)) continue;
      if (!isTierPracticed(n.tier) || state.scoredIds.has(n.id) || n.midi !== midi) continue;
      const d = Math.abs(n.startBeat - state.currentBeat);
      if (d <= 0.42 && d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    if (best) {
      state.scoredIds.add(best.id);
      state.hits += 1;
      state.totalChecked += 1;
      state.streak += 1;
      stage.flashKeyFeedback(midi, bestDist < 0.18 ? 'perfect' : 'good', tier);
    } else {
      state.streak = 0;
      stage.flashKeyFeedback(midi, 'miss', tier);
    }
    updateHud();
  }
}

function handleUserNoteOff(midi, tier = 'upper', src = 'kbd') {
  audio.noteOff(`${src}:${tier}:${midi}`);
  stage.activeUserMidis.delete(midi);
}

function triggerNotesInRange(fromBeat, toBeat, bps, nowMs) {
  const triggerBatch = [];
  for (const n of state.score.notes) {
    if (!isNoteInInstrument(n) || state.triggeredIds.has(n.id)) continue;
    if (n.startBeat >= fromBeat && n.startBeat <= toBeat) {
      const autoSound = state.practiceMode === 'watch' || !isTierPracticed(n.tier);
      if (autoSound) {
        state.triggeredIds.add(n.id);
        triggerBatch.push(n);
      }
    }
  }
  if (!triggerBatch.length) return;

  // Find top pitch per tier+beat so melody sings naturally over inner chord voices
  const maxMidiByGroup = new Map();
  for (const n of triggerBatch) {
    const gk = `${n.tier}:${Math.round(n.startBeat * 50)}`;
    maxMidiByGroup.set(gk, Math.max(maxMidiByGroup.get(gk) || -1, n.midi));
  }
  // Subtle human roll inside simultaneous notes (0–18 ms)
  triggerBatch.sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
  let rollIdx = 0;
  let lastGroup = '';
  for (const n of triggerBatch) {
    const gk = `${n.tier}:${Math.round(n.startBeat * 50)}`;
    if (gk !== lastGroup) {
      rollIdx = 0;
      lastGroup = gk;
    } else {
      rollIdx += 1;
    }
    const isChordTop = n.midi >= maxMidiByGroup.get(gk);
    const expr = computeExpressiveVelocity(state.score, n, { isChordTop });
    const durSec = Math.max(0.14, n.durationBeats / bps);
    const delaySec = Math.min(0.022, rollIdx * 0.007);
    audio.playNote(n.midi, {
      durationSec: durSec,
      velocity: expr.velocity,
      tier: n.tier,
      delaySec,
      accented: expr.accented,
    });
    if (expr.accented) stage.triggerAccent(nowMs);
    stage.spawnSparks(n.midi, n.tier);
  }
}

const SCHED_AHEAD_SEC = 0.14;

function getActiveJumpBoundary(loop, dsTaken = state.dsTaken, codaEntered = state.codaEntered) {
  const ds = state.score?.dsAlCoda;
  const bpb = state.score?.beatsPerMeasure || 4;
  if (loop) {
    return { kind: 'loop', endBeat: loop.endBeat, targetBeat: loop.startBeat };
  }
  if (ds && !dsTaken && !codaEntered) {
    return {
      kind: 'ds',
      endBeat: (ds.dsMeasure + 1) * bpb,
      targetBeat: ds.segnoMeasure * bpb,
      label: `D.S. → Bar ${ds.segnoMeasure + 1}`,
    };
  }
  if (ds && dsTaken && !codaEntered) {
    return {
      kind: 'coda',
      endBeat: (ds.toCodaMeasure + 1) * bpb,
      targetBeat: ds.codaMeasure * bpb,
      label: `To Coda → Bar ${ds.codaMeasure + 1}`,
    };
  }
  return null;
}

function scheduleNotesInRange(fromBeat, toBeat, bps, anchorTime, anchorBeat) {
  const triggerBatch = [];
  for (const n of state.score.notes) {
    if (!isNoteInInstrument(n) || state.schedTriggeredIds.has(n.id)) continue;
    if (n.startBeat >= fromBeat && n.startBeat <= toBeat) {
      const autoSound = state.practiceMode === 'watch' || !isTierPracticed(n.tier);
      if (autoSound) {
        state.schedTriggeredIds.add(n.id);
        triggerBatch.push(n);
      }
    }
  }
  if (!triggerBatch.length) return;

  const maxMidiByGroup = new Map();
  const countByGroup = new Map();
  for (const n of triggerBatch) {
    const gk = `${n.tier}:${Math.round(n.startBeat * 50)}`;
    maxMidiByGroup.set(gk, Math.max(maxMidiByGroup.get(gk) || -1, n.midi));
    countByGroup.set(gk, (countByGroup.get(gk) || 0) + 1);
  }
  triggerBatch.sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
  let rollIdx = 0;
  let lastGroup = '';
  for (const n of triggerBatch) {
    const gk = `${n.tier}:${Math.round(n.startBeat * 50)}`;
    if (gk !== lastGroup) {
      rollIdx = 0;
      lastGroup = gk;
    } else {
      rollIdx += 1;
    }
    const isChordTop = n.midi >= maxMidiByGroup.get(gk);
    const expr = computeExpressiveVelocity(state.score, n, { isChordTop });
    const durSec = Math.max(0.14, n.durationBeats / bps);
    // Keep fast single-note runs dead-even (0ms roll); tiny 4ms bloom only on 3+ note block chords
    const rollSec = (countByGroup.get(gk) || 1) >= 3 ? Math.min(0.012, rollIdx * 0.004) : 0;
    const whenSec = anchorTime + Math.max(0, (n.startBeat - anchorBeat) / bps) + rollSec;
    audio.playNote(n.midi, {
      durationSec: durSec,
      velocity: expr.velocity,
      tier: n.tier,
      whenSec,
      accented: expr.accented,
    });
    state.pendingVisualEvents.push({
      whenSec,
      midi: n.midi,
      tier: n.tier,
      accented: expr.accented,
    });
  }
}

/**
 * Sample-accurate Web Audio lookahead scheduler driven directly by audioCtx.currentTime.
 * Runs completely independent of requestAnimationFrame, SVG scrolling, or DOM painting,
 * eliminating audible jitter across rapid 16ths, sextuplets, and D.S. al Coda jumps!
 */
function scheduleAudioAhead() {
  if (!state.isPlaying || !state.score || state.practiceMode === 'wait' || !audio.ctx) return;
  const ctx = audio.ctx;
  const bps = (state.score.bpm * state.speed) / 60;
  const horizonSec = ctx.currentTime + SCHED_AHEAD_SEC;
  const loop = getLoopRange();

  for (let hop = 0; hop < 3; hop += 1) {
    const segHorizonBeat = state.schedAnchorBeat + (horizonSec - state.schedAnchorTime) * bps;
    const activeJump = getActiveJumpBoundary(loop, state.schedDsTaken, state.schedCodaEntered);
    const jumpCap = activeJump ? activeJump.endBeat - 0.002 : Infinity;
    const toBeat = Math.min(segHorizonBeat, jumpCap);

    if (toBeat >= state.schedBeat - 0.001) {
      scheduleNotesInRange(state.schedBeat - 0.001, toBeat, bps, state.schedAnchorTime, state.schedAnchorBeat);
      if (state.metronomeEnabled) {
        const firstInt = Math.max(0, Math.floor(state.schedBeat));
        const lastInt = Math.floor(toBeat);
        for (let bi = firstInt; bi <= lastInt; bi += 1) {
          if (bi > state.schedLastMetroBeat) {
            state.schedLastMetroBeat = bi;
            const whenSec = state.schedAnchorTime + Math.max(0, (bi - state.schedAnchorBeat) / bps);
            audio.playMetronomeClick(bi % state.score.beatsPerMeasure === 0, whenSec);
          }
        }
      }
      state.schedBeat = toBeat + 0.0005;
    }

    if (activeJump && segHorizonBeat >= activeJump.endBeat) {
      const jumpAudioTime = state.schedAnchorTime + Math.max(0, (activeJump.endBeat - state.schedAnchorBeat) / bps);
      if (activeJump.kind === 'ds') state.schedDsTaken = true;
      else if (activeJump.kind === 'coda') state.schedCodaEntered = true;
      state.schedAnchorBeat = activeJump.targetBeat;
      state.schedAnchorTime = jumpAudioTime;
      state.schedBeat = activeJump.targetBeat;
      state.schedLastMetroBeat = Math.floor(activeJump.targetBeat) - 1;
      state.schedTriggeredIds.clear();
      state.pendingJumpFlips.push({
        kind: activeJump.kind,
        atAudioTime: jumpAudioTime,
        targetBeat: activeJump.targetBeat,
        label: activeJump.label || '',
      });
      continue;
    }
    break;
  }
}

function animationLoop(nowMs) {
  requestAnimationFrame(animationLoop);

  if (state.isPlaying && state.score) {
    const dtSec = Math.min(0.08, Math.max(0, (nowMs - state.lastFrameMs) / 1000));
    state.lastFrameMs = nowMs;

    const bps = (state.score.bpm * state.speed) / 60;
    const loop = getLoopRange();

    if (state.practiceMode === 'wait') {
      const prevBeat = state.currentBeat;
      const activeJump = getActiveJumpBoundary(loop);
      const jumpCap = activeJump ? activeJump.endBeat - 0.002 : Infinity;
      const waitUpper = Math.min(state.currentBeat + 0.04, jumpCap);
      const unmet = state.score.notes.filter(
        (n) =>
          isNoteInInstrument(n) &&
          isTierPracticed(n.tier) &&
          !state.satisfiedWaitIds.has(n.id) &&
          n.startBeat <= waitUpper &&
          n.startBeat >= state.currentBeat - 0.35
      );
      if (unmet.length) {
        state.waitingNotes = unmet;
        stage.waitingNotes = unmet;
        updateHud();
      } else {
        state.waitingNotes = [];
        stage.waitingNotes = [];
        state.currentBeat += dtSec * bps;
      }
      if (activeJump && state.currentBeat >= activeJump.endBeat) {
        triggerNotesInRange(prevBeat - 0.02, jumpCap, bps, nowMs);
        const overshoot = Math.max(0, Math.min(0.25, state.currentBeat - activeJump.endBeat));
        if (activeJump.kind === 'ds') {
          state.dsTaken = true;
          seekToBeat(activeJump.targetBeat + overshoot, { keepDs: true, keepAudio: true });
          showToast(activeJump.label, 'info');
        } else if (activeJump.kind === 'coda') {
          state.codaEntered = true;
          seekToBeat(activeJump.targetBeat + overshoot, { keepDs: true, keepAudio: true });
          showToast(activeJump.label, 'info');
        } else {
          seekToBeat(activeJump.targetBeat + overshoot, { keepAudio: true });
        }
      } else {
        triggerNotesInRange(prevBeat - 0.02, Math.min(state.currentBeat + 0.01, jumpCap), bps, nowMs);
      }
    } else if (audio.ctx) {
      // Visual playhead locked directly to the hardware audio clock!
      const nowSec = audio.ctx.currentTime;
      while (state.pendingJumpFlips.length && nowSec >= state.pendingJumpFlips[0].atAudioTime) {
        const flip = state.pendingJumpFlips.shift();
        if (flip.kind === 'ds') {
          state.dsTaken = true;
          showToast(flip.label, 'info');
        } else if (flip.kind === 'coda') {
          state.codaEntered = true;
          showToast(flip.label, 'info');
        }
        state.audioAnchorBeat = flip.targetBeat;
        state.audioAnchorTime = flip.atAudioTime;
        state.triggeredIds.clear();
      }
      state.currentBeat = Math.max(0, state.audioAnchorBeat + (nowSec - state.audioAnchorTime) * bps);

      // Drain scheduled visual events (sparks, paw prints, accent flashes) in sync with sound
      // Guard against stale bursts when returning from a backgrounded browser tab.
      while (state.pendingVisualEvents.length && nowSec >= state.pendingVisualEvents[0].whenSec) {
        const ev = state.pendingVisualEvents.shift();
        if (nowSec - ev.whenSec < 0.25) {
          if (ev.accented) stage.triggerAccent(nowMs);
          stage.spawnSparks(ev.midi, ev.tier);
        }
      }

      const activeJump = getActiveJumpBoundary(loop);
      const jumpCap = activeJump ? activeJump.endBeat - 0.002 : Infinity;
      if (state.practiceMode === 'follow') {
        for (const n of state.score.notes) {
          if (!isNoteInInstrument(n) || !isTierPracticed(n.tier) || state.scoredIds.has(n.id)) continue;
          if (n.startBeat < state.currentBeat - 0.45 && n.startBeat <= jumpCap) {
            state.scoredIds.add(n.id);
            state.totalChecked += 1;
            state.streak = 0;
            updateHud();
          }
        }
      }
      if (!activeJump && state.currentBeat >= state.score.totalBeats + 0.5) {
        stopPlayback();
        seekToBeat(0);
      }
    }

    els.seekSlider.value = String(state.currentBeat);
    updateTimelineCounter();
  } else {
    state.lastFrameMs = nowMs;
  }

  // Sync active highlights across waterfall, keyboards, staff, and ABCDEFG text
  const activeIds = new Set();
  stage.activeAuto.upper.clear();
  stage.activeAuto.lower.clear();
  stage.activeAuto.pedal.clear();

  if (state.score) {
    for (const n of state.score.notes) {
      if (!isNoteInInstrument(n)) continue;
      if (state.currentBeat >= n.startBeat && state.currentBeat < n.startBeat + n.durationBeats) {
        activeIds.add(n.id);
        if (state.isPlaying && (state.practiceMode === 'watch' || !isTierPracticed(n.tier))) {
          stage.activeAuto[n.tier].add(n.midi);
        }
      }
    }
    staffRenderer.updatePlayhead(state.currentBeat, activeIds);
    syncTextHighlights(activeIds);
    const liveDyn = getDynamicAtBeat(state.score, state.currentBeat);
    stage.dsState = { dsTaken: state.dsTaken, codaEntered: state.codaEntered };
    stage.isPlaying = state.isPlaying;
    stage.bpm = state.score.bpm * state.speed;
    stage.currentDynamic = liveDyn;
    stage.showCat = state.showCat;
    if (els.dynamicBadge && els.dynamicText) {
      els.dynamicBadge.dataset.mood = liveDyn.mood.key;
      els.dynamicText.textContent = liveDyn.mark;
      document.documentElement.style.setProperty('--dyn-color', liveDyn.mood.color);
      document.documentElement.style.setProperty('--dyn-glow', liveDyn.mood.glow);
      document.documentElement.style.setProperty('--dyn-level', String(liveDyn.level.toFixed(2)));
    }
  }

  stage.render(state.currentBeat, nowMs);
}

function syncTextHighlights(activeIds) {
  for (const id of prevActiveToks) {
    if (!activeIds.has(id)) noteTokEls.get(id)?.classList.remove('is-playing');
  }
  for (const id of activeIds) {
    if (!prevActiveToks.has(id)) noteTokEls.get(id)?.classList.add('is-playing');
  }
  prevActiveToks = new Set(activeIds);

  const curBar = Math.floor(state.currentBeat / state.score.beatsPerMeasure);
  if (curBar !== lastBarIdx) {
    measureRowEls.get(lastBarIdx)?.classList.remove('is-current-bar');
    const row = measureRowEls.get(curBar);
    if (row) {
      row.classList.add('is-current-bar');
      if (state.isPlaying) {
        // Scroll ONLY vertically inside abcdefgContainer so the grid/staff pane never shifts horizontally!
        const box = els.abcdefgContainer;
        const rTop = row.offsetTop;
        const rBot = rTop + row.offsetHeight;
        if (rTop < box.scrollTop + 6 || rBot > box.scrollTop + box.clientHeight - 6) {
          box.scrollTop = Math.max(0, rTop - 24);
        }
      }
    }
    lastBarIdx = curBar;
  }
}

async function initWebMidi() {
  if (!navigator.requestMIDIAccess) return;
  try {
    const access = await navigator.requestMIDIAccess();
    const bind = () => {
      let c = 0;
      for (const inp of access.inputs.values()) {
        c += 1;
        inp.onmidimessage = (msg) => {
          const [st, note, vel] = msg.data;
          const cmd = st & 0xf0;
          if (cmd === 0x90 && vel > 0) handleUserNoteOn(note, 'upper', 'midi');
          else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) handleUserNoteOff(note, 'upper', 'midi');
        };
      }
      state.midiConnectedCount = c;
      updateKeyBindingsDisplay();
    };
    bind();
    access.onstatechange = bind;
  } catch {
    // Web MIDI unavailable
  }
}

async function initSession() {
  try {
    const res = await fetch('/api/session', { credentials: 'same-origin' });
    if (!res.ok) return;
    const data = await res.json();
    state.csrfToken = data.csrfToken || null;
  } catch {
    state.csrfToken = null;
  }
}

function populatePdfKeySelect() {
  els.pdfKeySelect.replaceChildren();
  const autoOpt = document.createElement('option');
  autoOpt.value = 'auto';
  autoOpt.textContent = 'Auto-detect';
  autoOpt.selected = true;
  els.pdfKeySelect.appendChild(autoOpt);
  for (const ks of KEY_SIGNATURES) {
    const opt = document.createElement('option');
    opt.value = String(ks.fifths);
    const info = getKeySignatureInfo(ks.fifths, 'major');
    opt.textContent = `${ks.short}${info.alteredLetters.length ? ` · ${info.alteredLetters.join(',')}` : ''}`;
    els.pdfKeySelect.appendChild(opt);
  }
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(new Error('Could not read PDF file.'));
    reader.readAsDataURL(file);
  });
}

async function runPdfToMidi(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    showToast('File exceeds 10 MB limit.', 'error');
    return;
  }
  const lower = (file.name || '').toLowerCase();
  if (!/\.(pdf|png|jpe?g|webp)$/.test(lower)) {
    showToast('Please choose a .pdf, .jpg, .jpeg, .png, or .webp sheet music file.', 'error');
    return;
  }
  state.lastPdfFile = file;

  const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  let payload = null;

  try {
    // 1. When running locally, try neural homr 1.0.0 backend FIRST (95%+ accuracy on PDF/JPG/PNG!)
    if (isLocalHost) {
      if (!state.csrfToken) await initSession();
      if (state.csrfToken) {
        els.pdfDropTitle.textContent = `Running neural OMR on ${file.name}… (15–45s/page)`;
        showToast('Running local homr 1.0 neural OMR…');
        try {
          const dataBase64 = await readFileAsBase64(file);
          const res = await fetch('/api/pdf-to-midi', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-CSRF-Token': state.csrfToken,
            },
            body: JSON.stringify({
              fileName: file.name,
              dataBase64,
              keyOverride: els.pdfKeySelect.value,
              timeSig: els.pdfTimeSelect.value,
              bpmOverride: els.pdfBpmInput.value ? Number.parseInt(els.pdfBpmInput.value, 10) : null,
              maxPages: Number.parseInt(els.pdfPagesSelect.value, 10) || 4,
              instrumentMode: state.instrument,
            }),
          });
          if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
            const p = await res.json();
            if (p?.ok) payload = p;
          }
        } catch {
          // Fall back seamlessly to client-side browser OMR below
        }
      }
    }

    // 2. Client-side in-browser OMR (works everywhere — GitHub Pages, offline, phones!)
    if (!payload) {
      els.pdfDropTitle.textContent = `Scanning ${file.name} right in your browser…`;
      showToast('Scanning sheet music in-browser (PDF / JPG / PNG)…');
      payload = await convertSheetInBrowser(file, {
        keyOverride: els.pdfKeySelect.value,
        timeSig: els.pdfTimeSelect.value,
        bpmOverride: els.pdfBpmInput.value ? Number.parseInt(els.pdfBpmInput.value, 10) : null,
        maxPages: Number.parseInt(els.pdfPagesSelect.value, 10) || 2,
      });
    }

    state.pendingPdfResult = payload;
    const d = payload.diagnostics;
    const engLabel = payload.engine === 'homr-1.0.0'
      ? 'homr Neural'
      : payload.engine === 'browser-omr'
        ? 'In-Browser OMR'
        : 'Raster';
    els.pdfResultSummary.textContent = `${d.notesDetected} notes · ${d.barsDetected} bars · ${d.detectedKeyName} · ${d.timeSig || els.pdfTimeSelect.value} (${engLabel})`;
    const firstPrev = d.previews?.[0];
    els.pdfResultSub.textContent = `${d.stavesDetected} staves · ${d.pagesProcessed} of ${d.totalPages || d.pagesProcessed} page(s) — download MusicXML/MIDI or load animation`;
    els.pdfDownloadXmlBtn.classList.toggle('hidden', !payload.musicXml);
    if (firstPrev?.image) {
      els.pdfPreviewImg.src = firstPrev.image;
      els.pdfPreviewImg.classList.remove('hidden');
    } else {
      els.pdfPreviewImg.classList.add('hidden');
    }
    els.pdfResultWrap.classList.remove('hidden');
    els.pdfDropTitle.textContent = `Loaded ${file.name} (drop another or tweak options to re-run)`;
    showToast(`Converted ${d.notesDetected} notes in ${d.detectedKeyName} (${engLabel})!`, 'success');
  } catch (err) {
    els.pdfDropTitle.textContent = 'Drop or choose a sheet music PDF / JPG / PNG';
    showToast(err.message || 'Could not convert sheet music file.', 'error');
  }
}

async function handleFileUpload(file) {
  if (!file) return;
  const name = file.name.toLowerCase();
  try {
    let parsed;
    if (name.endsWith('.mid') || name.endsWith('.midi')) {
      parsed = parseMIDI(await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ''));
    } else if (name.endsWith('.abc') || name.endsWith('.txt')) {
      parsed = parseAbcOrNoteText(await file.text(), state.score.keyFifths, state.score.mode);
    } else if (name.endsWith('.musicxml') || name.endsWith('.xml')) {
      parsed = parseMusicXML(await file.text(), file.name.replace(/\.[^.]+$/, ''));
    } else {
      throw new Error('Supported formats: .musicxml, .xml, .mid, .abc, .txt');
    }
    loadScore(parsed, true);
    els.importModal.classList.add('hidden');
    showToast(`Loaded "${state.score.title}" (${state.score.notes.length} notes)`, 'success');
  } catch (err) {
    showToast(err.message || 'Could not parse file.', 'error');
  }
}

function updateKeyModalDetail() {
  const f = Number.parseInt(els.targetKeySelect.value, 10) || 0;
  const info = getKeySignatureInfo(f, state.score.mode);
  const acc = info.alteredLetters.length ? info.alteredLetters.join(', ') : 'All natural keys';
  els.targetKeyDetail.textContent = `${info.major} / ${info.minor} · ${acc}`;
}

function bindEvents() {
  // Song select
  els.songSelect.addEventListener('change', () => {
    selectSongById(els.songSelect.value);
  });

  // Instrument toggle: Electone | Piano
  els.instrumentSwitch.querySelectorAll('.seg-opt').forEach((opt) => {
    opt.addEventListener('click', () => {
      state.instrument = opt.dataset.inst;
      els.instrumentSwitch.querySelectorAll('.seg-opt').forEach((x) => x.classList.toggle('is-active', x === opt));
      syncHandFilterLabels();
      refreshScoreViews();
      updateHud();
    });
  });

  // Popover Options menu
  els.menuTriggerBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    els.studioMenu.classList.toggle('hidden');
  });
  document.addEventListener('click', (ev) => {
    if (!els.studioMenu.contains(ev.target) && ev.target !== els.menuTriggerBtn) {
      els.studioMenu.classList.add('hidden');
    }
  });

  els.voiceSelect.addEventListener('change', () => {
    audio.setUpperVoice(els.voiceSelect.value);
  });
  els.toggleCatCompanion?.addEventListener('change', () => {
    state.showCat = els.toggleCatCompanion.checked;
    stage.showCat = state.showCat;
  });

  const syncFingersToggle = (on) => {
    state.showFingers = on;
    els.toggleFingers.checked = on;
    els.fingersChip.classList.toggle('is-on', on);
    stage.setOptions({ showFingers: on });
    staffRenderer.setOptions({ showFingers: on });
    renderAbcdefgEditorial();
  };
  els.toggleFingers.addEventListener('change', () => syncFingersToggle(els.toggleFingers.checked));
  els.fingersChip.addEventListener('click', () => syncFingersToggle(!state.showFingers));
  els.toggleStaffLetters.addEventListener('change', () => {
    state.showStaffLetters = els.toggleStaffLetters.checked;
    staffRenderer.setOptions({ showNoteLabels: state.showStaffLetters });
  });
  els.toggleSolfege.addEventListener('change', () => {
    state.notationStyle = els.toggleSolfege.checked ? 'solfege' : 'letter';
    refreshScoreViews();
  });
  els.toggleOctaves.addEventListener('change', () => {
    state.showOctaves = els.toggleOctaves.checked;
    refreshScoreViews();
  });
  els.toggleEditMode.addEventListener('change', () => {
    state.editMode = els.toggleEditMode.checked;
    els.editHintBar.classList.toggle('hidden', !state.editMode);
    staffRenderer.setOptions({ editMode: state.editMode });
    if (state.editMode) showToast('Click staff to add notes · Right-click note to delete');
  });

  els.undoEditBtn.addEventListener('click', () => {
    if (!state.undoStack.length) return;
    state.score = normalizeScore({ ...JSON.parse(state.undoStack.pop()), skipAutoPedal: true });
    refreshScoreViews();
  });
  els.clearScoreBtn.addEventListener('click', () => {
    pushUndo();
    state.score = normalizeScore({ ...state.score, notes: [], skipAutoPedal: true });
    refreshScoreViews();
  });

  els.exportMidiBtn.addEventListener('click', () => {
    const midiBytes = exportScoreToMidiBytes(state.score);
    triggerMidiDownload(midiBytes, state.score.title);
    showToast(`Exported ${state.score.title}.mid`, 'success');
    els.studioMenu.classList.add('hidden');
  });

  els.copyAbcdefgBtn.addEventListener('click', async () => {
    const txt = exportScoreAsText(state.score, {
      showOctave: state.showOctaves,
      notationStyle: state.notationStyle,
      instrument: state.instrument,
    });
    try {
      await navigator.clipboard.writeText(txt);
      showToast('Copied ABCDEFG notes!', 'success');
    } catch {
      showToast('Use Export .txt instead.', 'error');
    }
    els.studioMenu.classList.add('hidden');
  });

  els.downloadTxtBtn.addEventListener('click', () => {
    const txt = exportScoreAsText(state.score, {
      showOctave: state.showOctaves,
      notationStyle: state.notationStyle,
      instrument: state.instrument,
    });
    const url = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.score.title.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase()}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    els.studioMenu.classList.add('hidden');
  });

  // View Switch (Split / Staff / Letters)
  els.scoreViewSwitch.querySelectorAll('.seg-opt').forEach((opt) => {
    opt.addEventListener('click', () => {
      els.scoreViewSwitch.querySelectorAll('.seg-opt').forEach((x) => x.classList.toggle('is-active', x === opt));
      els.scoreWorkspace.className = `score-workspace view-${opt.dataset.view}`;
      window.setTimeout(() => stage.resize(), 30);
    });
  });

  // Transport controls
  els.playPauseBtn.addEventListener('click', togglePlay);
  els.restartBtn.addEventListener('click', () => {
    const loop = getLoopRange();
    seekToBeat(loop ? loop.startBeat : 0);
  });
  els.seekSlider.addEventListener('input', () => {
    seekToBeat(Number.parseFloat(els.seekSlider.value) || 0);
  });
  els.speedSlider.addEventListener('input', () => {
    state.speed = Math.max(0.25, Math.min(2.0, Number.parseFloat(els.speedSlider.value) || 1.0));
    reanchorAudioSpeed();
    updateTempoReadout();
    updateHud();
  });

  // Practice mode
  els.practiceModeGroup.querySelectorAll('.seg-opt').forEach((opt) => {
    opt.addEventListener('click', () => {
      els.practiceModeGroup.querySelectorAll('.seg-opt').forEach((x) => x.classList.toggle('is-active', x === opt));
      state.practiceMode = opt.dataset.mode;
      state.waitingNotes = [];
      stage.waitingNotes = [];
      state.satisfiedWaitIds.clear();
      state.scoredIds.clear();
      state.hits = 0;
      state.totalChecked = 0;
      state.streak = 0;
      if (state.isPlaying) {
        if (state.practiceMode === 'wait') stopAudioScheduler();
        else startAudioScheduler();
      }
      updateHud();
    });
  });

  // Loop & Metronome & Volume
  const syncLoop = () => {
    state.loopStartBar = Math.max(1, Number.parseInt(els.loopStartInput.value, 10) || 1);
    state.loopEndBar = Math.max(state.loopStartBar, Number.parseInt(els.loopEndInput.value, 10) || state.loopStartBar);
    stage.setOptions({ loopRange: getLoopRange() });
  };
  els.loopChip.addEventListener('click', () => {
    state.loopEnabled = !state.loopEnabled;
    els.loopChip.classList.toggle('is-on', state.loopEnabled);
    els.loopRangeInline.classList.toggle('hidden', !state.loopEnabled);
    syncLoop();
  });
  els.loopStartInput.addEventListener('change', syncLoop);
  els.loopEndInput.addEventListener('change', syncLoop);

  els.metroChip.addEventListener('click', () => {
    state.metronomeEnabled = !state.metronomeEnabled;
    els.metroChip.classList.toggle('is-on', state.metronomeEnabled);
  });
  els.volumeSlider.addEventListener('input', () => {
    audio.setVolume(Number.parseFloat(els.volumeSlider.value));
  });

  els.octDown.addEventListener('click', () => {
    state.baseOctave = Math.max(2, state.baseOctave - 1);
    updateKeyBindingsDisplay();
  });
  els.octUp.addEventListener('click', () => {
    state.baseOctave = Math.min(6, state.baseOctave + 1);
    updateKeyBindingsDisplay();
  });

  // Import Modal
  els.openImportBtn.addEventListener('click', () => {
    populatePdfKeySelect();
    populateKeySelect(els.textKeySelect, state.score.keyFifths);
    els.importModal.classList.remove('hidden');
  });
  els.pdfFileInput.addEventListener('change', () => {
    const f = els.pdfFileInput.files?.[0];
    if (f) runPdfToMidi(f);
    els.pdfFileInput.value = '';
  });
  if (els.pdfDropzone) {
    ['dragenter', 'dragover'].forEach((evt) => {
      els.pdfDropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        els.pdfDropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend'].forEach((evt) => {
      els.pdfDropzone.addEventListener(evt, () => {
        els.pdfDropzone.classList.remove('is-dragover');
      });
    });
    els.pdfDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      els.pdfDropzone.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) runPdfToMidi(f);
    });
  }
  for (const ctrl of [els.pdfKeySelect, els.pdfTimeSelect, els.pdfPagesSelect]) {
    ctrl.addEventListener('change', () => {
      if (state.lastPdfFile) runPdfToMidi(state.lastPdfFile);
    });
  }
  els.pdfDownloadXmlBtn.addEventListener('click', () => {
    if (!state.pendingPdfResult?.musicXml) return;
    const safeName = (state.pendingPdfResult.score?.title || 'score').replace(/[^a-z0-9-_]+/gi, '_').toLowerCase();
    const url = URL.createObjectURL(new Blob([state.pendingPdfResult.musicXml], { type: 'application/vnd.recordare.musicxml+xml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.musicxml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Downloaded MusicXML (.musicxml) — opens cleanly in MuseScore 4!', 'success');
  });
  els.pdfDownloadMidiBtn.addEventListener('click', () => {
    if (!state.pendingPdfResult?.midiBase64) return;
    const raw = atob(state.pendingPdfResult.midiBase64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    triggerMidiDownload(bytes, state.pendingPdfResult.score?.title || 'pdf_transcription');
    showToast('Downloaded Standard MIDI (.mid)!', 'success');
  });
  els.pdfLoadBtn.addEventListener('click', () => {
    if (!state.pendingPdfResult?.score) return;
    loadScore({ ...state.pendingPdfResult.score, id: `pdf-${Date.now()}` }, true);
    els.importModal.classList.add('hidden');
    showToast(`Loaded "${state.score.title}" into ${state.instrument === 'electone' ? 'Electone' : 'Piano'} Studio!`, 'success');
  });
  els.closeImportBtn.addEventListener('click', () => els.importModal.classList.add('hidden'));
  els.importModal.addEventListener('click', (ev) => {
    if (ev.target === els.importModal) els.importModal.classList.add('hidden');
  });

  document.querySelectorAll('.modal-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.modal-tab').forEach((t) => t.classList.toggle('is-active', t === tab));
      const id = tab.dataset.mtab;
      document.querySelectorAll('.mtab-pane').forEach((p) => p.classList.toggle('hidden', p.id !== `mtab-${id}`));
    });
  });

  els.loadSampleAbcBtn.addEventListener('click', () => {
    els.abcTextarea.value = SAMPLE_ELECTONE_ABC;
    els.textKeySelect.value = '1';
  });
  els.parseTextBtn.addEventListener('click', () => {
    try {
      const f = Number.parseInt(els.textKeySelect.value, 10) || 0;
      const parsed = parseAbcOrNoteText(els.abcTextarea.value, f, 'major');
      loadScore(parsed, true);
      els.importModal.classList.add('hidden');
      showToast(`Transcribed ${state.score.notes.length} notes!`, 'success');
    } catch (err) {
      showToast(err.message || 'Could not parse notes.', 'error');
    }
  });
  els.scoreFileInput.addEventListener('change', () => {
    const f = els.scoreFileInput.files?.[0];
    if (f) handleFileUpload(f);
    els.scoreFileInput.value = '';
  });

  // Key Signature / Transpose Modal
  const openKeyModal = () => {
    populateKeySelect(els.targetKeySelect, state.score.keyFifths);
    updateKeyModalDetail();
    els.keyModal.classList.remove('hidden');
    els.studioMenu.classList.add('hidden');
  };
  els.keyBadge.addEventListener('click', openKeyModal);
  els.openKeyMenuBtn.addEventListener('click', openKeyModal);
  els.closeKeyModalBtn.addEventListener('click', () => els.keyModal.classList.add('hidden'));
  els.keyModal.addEventListener('click', (ev) => {
    if (ev.target === els.keyModal) els.keyModal.classList.add('hidden');
  });
  els.targetKeySelect.addEventListener('change', updateKeyModalDetail);

  // Library Search Modal (⌘K / Ctrl+K)
  let libCat = 'All';
  const libOrder = ['All', 'Featured & Studies', 'Baroque', 'Classical', 'Romantic', 'Impressionist & Modern', 'Ragtime'];
  const getAllLibraryEntries = () => {
    const out = [];
    const seen = new Set();
    for (const s of state.songs) {
      seen.add(s.id);
      out.push({
        id: s.id,
        title: s.title,
        composer: s.composer || '',
        category: getSongCategory(s),
        keyFifths: s.keyFifths,
        mode: s.mode,
        bars: s.totalMeasures,
        difficulty: s.difficulty || 'Intermediate',
      });
    }
    for (const e of LIBRARY_CATALOG) {
      if (seen.has(e.id)) continue;
      out.push(e);
    }
    return out;
  };
  const renderLibraryList = () => {
    if (!els.libraryList) return;
    const all = getAllLibraryEntries();
    const q = (els.librarySearchInput?.value || '').trim().toLowerCase();
    const matches = all.filter((e) => {
      if (libCat !== 'All' && e.category !== libCat) return false;
      if (!q) return true;
      const ks = getKeySignatureInfo(e.keyFifths, e.mode);
      const hay = `${e.title} ${e.composer} ${e.category} ${ks.shortName} ${ks.displayName} ${e.difficulty}`.toLowerCase();
      return hay.includes(q);
    });
    if (els.libraryCountLabel) {
      els.libraryCountLabel.textContent = q || libCat !== 'All'
        ? `${matches.length} of ${all.length} pieces`
        : `${all.length} open-source & featured pieces`;
    }
    els.libraryList.replaceChildren();
    if (!matches.length) {
      const emp = document.createElement('div');
      emp.className = 'lib-empty';
      emp.textContent = 'No matching pieces found.';
      els.libraryList.appendChild(emp);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of matches.slice(0, 220)) {
      const row = document.createElement('div');
      row.className = `lib-row${item.id === state.score.id ? ' is-current' : ''}`;
      row.setAttribute('role', 'listitem');
      const main = document.createElement('div');
      main.className = 'lib-row-main';
      const t = document.createElement('span');
      t.className = 'lib-row-title';
      t.textContent = item.title;
      const sub = document.createElement('span');
      sub.className = 'lib-row-sub';
      sub.textContent = `${item.composer} · ${item.difficulty || 'Intermediate'}`;
      main.append(t, sub);
      const meta = document.createElement('span');
      meta.className = 'lib-row-meta';
      const ks = getKeySignatureInfo(item.keyFifths, item.mode);
      meta.textContent = `${ks.shortName} · ${item.bars || '?'}b`;
      row.append(main, meta);
      row.addEventListener('click', () => {
        els.libraryModal.classList.add('hidden');
        selectSongById(item.id);
      });
      frag.appendChild(row);
    }
    els.libraryList.appendChild(frag);
  };
  const renderLibraryCats = () => {
    if (!els.libraryCatBar) return;
    els.libraryCatBar.replaceChildren();
    for (const cat of libOrder) {
      const pill = document.createElement('span');
      pill.className = `lib-cat-pill${cat === libCat ? ' is-active' : ''}`;
      pill.textContent = cat === 'Impressionist & Modern' ? 'Impressionist' : cat === 'Featured & Studies' ? 'Featured' : cat;
      pill.addEventListener('click', () => {
        libCat = cat;
        renderLibraryCats();
        renderLibraryList();
      });
      els.libraryCatBar.appendChild(pill);
    }
  };
  const openLibraryModal = () => {
    if (!els.libraryModal) return;
    renderLibraryCats();
    renderLibraryList();
    els.libraryModal.classList.remove('hidden');
    els.studioMenu.classList.add('hidden');
    window.setTimeout(() => els.librarySearchInput?.focus(), 20);
  };
  els.openLibraryBtn?.addEventListener('click', openLibraryModal);
  els.closeLibraryModalBtn?.addEventListener('click', () => els.libraryModal.classList.add('hidden'));
  els.libraryModal?.addEventListener('click', (ev) => {
    if (ev.target === els.libraryModal) els.libraryModal.classList.add('hidden');
  });
  els.librarySearchInput?.addEventListener('input', renderLibraryList);
  els.applyKeyChangeBtn.addEventListener('click', () => {
    const f = Number.parseInt(els.targetKeySelect.value, 10) || 0;
    const mode = els.keyTransformMode.value;
    pushUndo();
    state.score = changeScoreKeySignature(state.score, f, mode);
    refreshScoreViews();
    els.keyModal.classList.add('hidden');
    const info = getKeySignatureInfo(state.score.keyFifths, state.score.mode);
    showToast(`${mode === 'transpose' ? 'Transposed' : 'Updated'} to ${info.displayName}`, 'success');
  });

  // Keyboard Piano Playing + Shortcuts
  const codeToOff = new Map(QWERTY_OFFSETS.map(([c, , off]) => [c, off]));
  window.addEventListener('keydown', (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.code === 'KeyK') {
      ev.preventDefault();
      openLibraryModal();
      return;
    }
    if (ev.code === 'Escape') {
      els.importModal.classList.add('hidden');
      els.keyModal.classList.add('hidden');
      els.libraryModal?.classList.add('hidden');
      els.studioMenu.classList.add('hidden');
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.code === 'Space') { ev.preventDefault(); togglePlay(); return; }
    if (ev.code === 'KeyR' && !ev.metaKey && !ev.ctrlKey) { ev.preventDefault(); seekToBeat(0); return; }
    if (ev.code === 'BracketLeft') { state.baseOctave = Math.max(2, state.baseOctave - 1); updateKeyBindingsDisplay(); return; }
    if (ev.code === 'BracketRight') { state.baseOctave = Math.min(6, state.baseOctave + 1); updateKeyBindingsDisplay(); return; }

    const off = codeToOff.get(ev.code);
    if (off !== undefined && !ev.repeat && !state.pressedCodes.has(ev.code)) {
      ev.preventDefault();
      state.pressedCodes.add(ev.code);
      handleUserNoteOn((state.baseOctave + 1) * 12 + off, 'upper', `kbd-${ev.code}`);
    }
  });

  window.addEventListener('keyup', (ev) => {
    const off = codeToOff.get(ev.code);
    if (off !== undefined && state.pressedCodes.has(ev.code)) {
      state.pressedCodes.delete(ev.code);
      handleUserNoteOff((state.baseOctave + 1) * 12 + off, 'upper', `kbd-${ev.code}`);
    }
  });

  window.addEventListener('resize', () => stage.resize());
}

// Initialize Electone Studio (CSRF session fetched lazily when running PDF OMR)
bindEvents();
syncHandFilterLabels();
loadScore(BUILTIN_SONGS[0]);
initWebMidi();
requestAnimationFrame(animationLoop);
