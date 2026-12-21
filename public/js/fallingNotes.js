/**
 * KeyFlow 60fps Falling-Notes Stage — Yamaha Electone 3-Tier Console & Grand Piano
 * Features:
 *   - Authentic stacked Electone Stagea keyboards: Upper Manual (UK · cyan),
 *     Lower Manual (LK · amber), and dark-walnut Pedalboard (PK · emerald)
 *   - Pitch-aligned waterfall bars with ABCDEFG names + finger numbers (1-5 / ^ / o)
 *   - Articulated 2D Animated Hands (RH & LH with smooth anticipation gliding,
 *     anatomical palm + 5 independently bending fingers pressing down onto exact keys)
 *   - Animated Left Foot Toe/Heel Pedal Guide on the Electone Pedalboard
 *   - Click/drag playing across any tier!
 */

import {
  isBlackKey,
  midiToSpelledNote,
  formatNoteLabel,
  getKeyAlterMap,
  LETTERS,
  LETTER_TO_SEMITONE,
} from './musicTheory.js';

export class FallingNotesStage {
  constructor(canvasEl, callbacks = {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.onUserKeyDown = callbacks.onUserKeyDown || (() => {});
    this.onUserKeyUp = callbacks.onUserKeyUp || (() => {});

    this.score = null;
    this.instrument = 'electone'; // 'electone' | 'piano'
    this.minMidi = 36; // C2
    this.maxMidi = 84; // C6
    this.pixelsPerBeat = 108;

    this.showKeyLabels = true;
    this.showBarLabels = true;
    this.showKeySigDots = true;
    this.showFingers = true;
    this.showCat = true;
    this.isPlaying = false;
    this.bpm = 87;
    this.currentDynamic = { mark: 'mf', level: 0.66, mood: { key: 'happy', color: '#fcd34d', glow: 'rgba(252, 211, 77, 0.28)' } };
    this.lastAccentMs = 0;
    this.notationStyle = 'letter';
    this.handMode = 'all'; // 'all' | 'upper' | 'lower' | 'pedal'
    this.loopRange = null;
    this.dsState = { dsTaken: false, codaEntered: false };

    // Layout geometry computed on resize
    this.dpr = 1;
    this.width = 1000;
    this.height = 480;
    this.waterfallBottom = 250;
    this.tierRects = { upper: null, lower: null, pedal: null };
    this.keyLayout = []; // Shared horizontal X positions across all aligned tiers
    this.keyByMidi = new Map();
    this.keyBindings = new Map();

    // Runtime visual state
    this.activeAuto = { upper: new Set(), lower: new Set(), pedal: new Set() };
    this.activeUserMidis = new Map(); // midi -> tier
    this.waitingNotes = [];
    this.hitFeedback = new Map();
    this.particles = [];

    this.pointerActive = null; // { midi, tier }
    this._bindPointerEvents();
    this.resize();
  }

  setKeyBindings(bindingMap) {
    this.keyBindings = bindingMap;
  }

  setInstrument(mode) {
    this.instrument = mode === 'piano' ? 'piano' : 'electone';
    this.resize();
  }

  setScore(score) {
    this.score = score;
    let lo = 48;
    let hi = 84;
    for (const n of score.notes) {
      if (n.tier === 'pedal') continue; // pedal uses C2..G3
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    if (this.instrument === 'electone') {
      // Allow LK to show low bass octaves cleanly down to C1 when needed; PK remains authentic C2..G3
      this.minMidi = lo < 36 ? Math.max(24, Math.floor((lo - 1) / 12) * 12) : 36;
      this.maxMidi = Math.max(84, Math.min(108, Math.ceil((hi + 2) / 12) * 12));
    } else {
      this.minMidi = Math.max(21, Math.floor((lo - 2) / 12) * 12);
      this.maxMidi = Math.min(108, Math.ceil((hi + 2) / 12) * 12);
      if (this.maxMidi - this.minMidi < 48) {
        this.minMidi = Math.max(21, Math.min(this.minMidi, 36));
        this.maxMidi = Math.min(108, this.minMidi + 60);
      }
    }
    this._computeGeometry();
  }

  setOptions(opts) {
    Object.assign(this, opts);
  }

  resize() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width < 10) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = Math.floor(rect.width);
    this.height = Math.max(360, Math.floor(rect.height || 460));
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this._computeGeometry();
  }

  _computeGeometry() {
    const H = this.height;
    const W = this.width;

    if (this.instrument === 'electone') {
      const pedalH = Math.max(40, Math.min(54, Math.round(H * 0.11)));
      const manualH = Math.max(66, Math.min(88, Math.round(H * 0.175)));
      const gap = 8;
      const bottomPad = 6;

      const pedalY = H - bottomPad - pedalH;
      const lowerY = pedalY - gap - manualH;
      const upperY = lowerY - gap - manualH;
      this.waterfallBottom = upperY - 4;

      this.tierRects = {
        upper: { y: upperY, h: manualH, label: 'UK', accent: '#22d3ee' },
        lower: { y: lowerY, h: manualH, label: 'LK', accent: '#fbbf24' },
        pedal: { y: pedalY, h: pedalH, label: 'PK', accent: '#34d399' },
      };
    } else {
      const kbH = Math.max(118, Math.min(156, Math.round(H * 0.32)));
      const kbY = H - kbH - 2;
      this.waterfallBottom = kbY - 4;
      this.tierRects = {
        upper: { y: kbY, h: kbH, label: '', accent: '#22d3ee' },
        lower: null,
        pedal: null,
      };
    }

    // Reserve subtle left gutter for Electone tier badges (UK / LK / PK)
    const leftPad = this.instrument === 'electone' ? 30 : 0;
    const usableW = Math.max(200, W - leftPad);

    const whites = [];
    for (let m = this.minMidi; m <= this.maxMidi; m += 1) {
      if (!isBlackKey(m)) whites.push(m);
    }
    const whiteW = usableW / Math.max(1, whites.length);
    const blackW = whiteW * 0.62;

    this.keyLayout = [];
    this.keyByMidi.clear();
    const whiteIdxMap = new Map();

    whites.forEach((m, idx) => {
      const k = { midi: m, isBlack: false, x: leftPad + idx * whiteW, w: whiteW };
      this.keyLayout.push(k);
      this.keyByMidi.set(m, k);
      whiteIdxMap.set(m, idx);
    });

    for (let m = this.minMidi; m <= this.maxMidi; m += 1) {
      if (!isBlackKey(m)) continue;
      const prev = whiteIdxMap.get(m - 1);
      if (prev === undefined) continue;
      const k = { midi: m, isBlack: true, x: leftPad + (prev + 1) * whiteW - blackW / 2, w: blackW };
      this.keyLayout.push(k);
      this.keyByMidi.set(m, k);
    }
  }

  _midiToCenterX(midi) {
    const exact = this.keyByMidi.get(Math.round(midi));
    if (exact) return exact.x + exact.w / 2;
    const lo = this.keyByMidi.get(Math.floor(midi));
    const hi = this.keyByMidi.get(Math.ceil(midi));
    if (lo && hi) {
      const frac = midi - Math.floor(midi);
      return lo.x + lo.w / 2 + (hi.x + hi.w / 2 - (lo.x + lo.w / 2)) * frac;
    }
    return this.width / 2;
  }

  triggerAccent(nowMs = performance.now()) {
    this.lastAccentMs = nowMs;
  }

  spawnSparks(midi, tier = 'upper') {
    const key = this.keyByMidi.get(midi);
    if (!key) return;
    const rect = this._getTierRect(tier);
    const cx = key.x + key.w / 2;
    const color =
      tier === 'pedal' ? '#6ee7b7'
        : tier === 'lower' ? '#fcd34d'
          : tier === 'user' ? '#f497a9'
            : '#67e8f9';
    if (this.showCat && Math.random() < 0.28) {
      this.particles.push({
        x: cx + (Math.random() - 0.5) * 6,
        y: rect.y - 4,
        vx: (Math.random() - 0.5) * 0.7,
        vy: -1.35 - Math.random() * 0.9,
        size: 3.6 + Math.random() * 1.4,
        alpha: 0.92,
        color,
        kind: 'paw',
      });
    }
    const count = tier === 'user' ? 7 : 5;
    for (let i = 0; i < count; i += 1) {
      const angle = -Math.PI * (0.15 + Math.random() * 0.7);
      const speed = 1.2 + Math.random() * 2.5;
      this.particles.push({
        x: cx + (Math.random() - 0.5) * key.w * 0.5,
        y: rect.y + 1,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.5,
        size: 1.8 + Math.random() * 2,
        alpha: 1,
        color,
        kind: 'spark',
      });
    }
  }

  flashKeyFeedback(midi, type = 'perfect', tier = 'upper') {
    const color = type === 'miss' ? '#fb7185' : type === 'good' ? '#fbbf24' : '#34d399';
    this.hitFeedback.set(`${tier}:${midi}`, { color, alpha: 1 });
  }

  _getTierRect(tier) {
    if (this.instrument === 'piano') return this.tierRects.upper;
    if (tier === 'pedal') return this.tierRects.pedal;
    if (tier === 'lower') return this.tierRects.lower;
    return this.tierRects.upper;
  }

  _bindPointerEvents() {
    const hitTest = (ev) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;

      let tier = null;
      if (this.instrument === 'electone') {
        for (const name of ['upper', 'lower', 'pedal']) {
          const r = this.tierRects[name];
          if (r && y >= r.y && y <= r.y + r.h) {
            tier = name;
            break;
          }
        }
      } else {
        const r = this.tierRects.upper;
        if (r && y >= r.y && y <= r.y + r.h) tier = 'upper';
      }
      if (!tier) return null;

      const tRect = this.tierRects[tier];
      const localY = y - tRect.y;
      const blackH = tRect.h * (tier === 'pedal' ? 0.52 : 0.62);

      for (const k of this.keyLayout) {
        if (k.isBlack && x >= k.x && x <= k.x + k.w && localY <= blackH) {
          return { midi: k.midi, tier };
        }
      }
      for (const k of this.keyLayout) {
        if (!k.isBlack && x >= k.x && x <= k.x + k.w) {
          return { midi: k.midi, tier };
        }
      }
      return null;
    };

    this.canvas.addEventListener('pointerdown', (ev) => {
      const hit = hitTest(ev);
      if (hit) {
        this.canvas.setPointerCapture(ev.pointerId);
        this.pointerActive = hit;
        this.onUserKeyDown(hit.midi, hit.tier);
      }
    });

    this.canvas.addEventListener('pointermove', (ev) => {
      if (!this.pointerActive) return;
      const hit = hitTest(ev);
      if (!hit || hit.midi !== this.pointerActive.midi || hit.tier !== this.pointerActive.tier) {
        this.onUserKeyUp(this.pointerActive.midi, this.pointerActive.tier);
        this.pointerActive = hit;
        if (hit) this.onUserKeyDown(hit.midi, hit.tier);
      }
    });

    const release = () => {
      if (this.pointerActive) {
        this.onUserKeyUp(this.pointerActive.midi, this.pointerActive.tier);
        this.pointerActive = null;
      }
    };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);
  }

  _getKeySigPitchClasses() {
    const fifths = this.score?.keyFifths ?? 0;
    const alterMap = getKeyAlterMap(fifths);
    const altered = new Set();
    for (const l of LETTERS) {
      if (alterMap[l] !== 0) {
        altered.add(((LETTER_TO_SEMITONE[l] + alterMap[l]) % 12 + 12) % 12);
      }
    }
    return altered;
  }

  render(currentBeat, nowMs = performance.now()) {
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    const W = this.width;
    const H = this.height;
    const wfBot = this.waterfallBottom;

    // 1. Warm Velvet Midnight-Plum Conservatory Backdrop + Live Dynamic Aura
    ctx.fillStyle = '#0e0c1a';
    ctx.fillRect(0, 0, W, H);

    const bgGrad = ctx.createLinearGradient(0, 0, 0, wfBot);
    bgGrad.addColorStop(0, '#0d0b18');
    bgGrad.addColorStop(1, '#1d1733');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, wfBot);

    const mood = this.currentDynamic?.mood || { key: 'happy', color: '#fcd34d', glow: 'rgba(252, 211, 77, 0.24)' };
    const dynLevel = this.currentDynamic?.level || 0.66;
    const beatBreathe = this.isPlaying
      ? 0.72 + 0.28 * Math.pow(Math.abs(Math.sin((nowMs / 1000) * (this.bpm / 60) * Math.PI * 0.5)), 2)
      : 0.50 + 0.14 * Math.sin(nowMs * 0.0018);
    const accentFlash = Math.max(0, 1 - (nowMs - this.lastAccentMs) / 360);
    const auraR = Math.max(240, W * (0.28 + dynLevel * 0.20 + accentFlash * 0.09));
    const aura = ctx.createRadialGradient(W * 0.5, wfBot + 10, 10, W * 0.5, wfBot + 10, auraR);
    aura.addColorStop(0, mood.glow);
    aura.addColorStop(1, 'rgba(14, 12, 26, 0)');
    ctx.save();
    ctx.globalAlpha = Math.min(1, (0.42 + dynLevel * 0.52) * beatBreathe + accentFlash * 0.32);
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, W, wfBot);
    ctx.restore();

    // 2. Subtle octave lane grid
    for (const k of this.keyLayout) {
      if (k.isBlack) {
        ctx.fillStyle = 'rgba(2, 6, 23, 0.42)';
        ctx.fillRect(k.x, 0, k.w, wfBot);
      } else if (k.midi % 12 === 0) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(k.x, 0);
        ctx.lineTo(k.x, wfBot);
        ctx.stroke();
      }
    }

    // 3. Measure & Beat Grid + Loop Shading
    if (this.score) {
      const visibleBeats = wfBot / this.pixelsPerBeat + 1.5;
      if (this.loopRange) {
        const yBot = wfBot - (this.loopRange.startBeat - currentBeat) * this.pixelsPerBeat;
        const yTop = wfBot - (this.loopRange.endBeat - currentBeat) * this.pixelsPerBeat;
        const ct = Math.max(0, yTop);
        const cb = Math.min(wfBot, yBot);
        if (cb > ct) {
          ctx.fillStyle = 'rgba(167, 139, 250, 0.08)';
          ctx.fillRect(0, ct, W, cb - ct);
        }
      }

      const bPerBar = this.score.beatsPerMeasure || 4;
      for (let b = Math.max(0, Math.floor(currentBeat)); b <= Math.ceil(currentBeat + visibleBeats); b += 1) {
        const y = wfBot - (b - currentBeat) * this.pixelsPerBeat;
        if (y < 0 || y > wfBot) continue;
        const isBar = b % bPerBar === 0;
        ctx.strokeStyle = isBar ? 'rgba(148, 163, 184, 0.2)' : 'rgba(148, 163, 184, 0.06)';
        ctx.lineWidth = isBar ? 1.1 : 1;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }

      // 4. Falling Note Bars (strictly skip Electone pedal notes in Piano mode!)
      //    Respect D.S. al Coda lookahead so jumping bars preview accurately!
      const lookahead = visibleBeats + 1;
      const tierOrder = { pedal: 0, lower: 1, upper: 2 };
      const isElectone = this.instrument === 'electone';
      const ds = !this.loopRange ? this.score.dsAlCoda : null;
      const dsJump = ds && !this.dsState?.dsTaken && !this.dsState?.codaEntered
        ? { fromEnd: (ds.dsMeasure + 1) * bPerBar, toStart: ds.segnoMeasure * bPerBar }
        : ds && this.dsState?.dsTaken && !this.dsState?.codaEntered
          ? { fromEnd: (ds.toCodaMeasure + 1) * bPerBar, toStart: ds.codaMeasure * bPerBar }
          : null;
      const windowEnd = currentBeat + lookahead;
      const spansJump = dsJump && currentBeat < dsJump.fromEnd && windowEnd > dsJump.fromEnd;

      const visibleNotes = [];
      for (const n of this.score.notes) {
        if (!isElectone && n.tier === 'pedal') continue;
        if (spansJump) {
          if (n.startBeat + n.durationBeats >= currentBeat - 0.12 && n.startBeat < dsJump.fromEnd - 0.001) {
            visibleNotes.push(n);
          }
          const rem = windowEnd - dsJump.fromEnd;
          if (n.startBeat >= dsJump.toStart - 0.001 && n.startBeat <= dsJump.toStart + rem) {
            visibleNotes.push({ ...n, startBeat: dsJump.fromEnd + (n.startBeat - dsJump.toStart) });
          }
        } else {
          if (n.startBeat + n.durationBeats < currentBeat - 0.12) continue;
          if (n.startBeat > windowEnd) break;
          visibleNotes.push(n);
        }
      }
      visibleNotes.sort((a, b) => tierOrder[a.tier] - tierOrder[b.tier]);

      for (const note of visibleNotes) {
        const key = this.keyByMidi.get(note.midi);
        if (!key) continue;

        const yBot = wfBot - (note.startBeat - currentBeat) * this.pixelsPerBeat;
        const barH = Math.max(14, note.durationBeats * this.pixelsPerBeat - 2);
        const yTop = yBot - barH;
        if (yTop > wfBot || yBot < -8) continue;

        const isMuted = this.handMode !== 'all' && this.handMode !== note.tier;
        const isNow = currentBeat >= note.startBeat && currentBeat < note.startBeat + note.durationBeats;

        const pad = key.isBlack ? 1 : 2;
        const bx = key.x + pad;
        const bw = Math.max(8, key.w - pad * 2);
        const clippedBot = Math.min(wfBot, yBot);
        const clippedH = Math.max(4, clippedBot - yTop);

        ctx.save();
        const dynAlpha = 0.74 + (this.currentDynamic?.level || 0.66) * 0.26;
        ctx.globalAlpha = isMuted ? 0.18 : (note.tier === 'pedal' ? 0.88 : dynAlpha);

        // Warm expressive tier color palette (soft shimmer in p, vibrant glow in f/ff)
        const grad = ctx.createLinearGradient(bx, yTop, bx + bw, clippedBot);
        if (note.tier === 'pedal') {
          grad.addColorStop(0, '#059669');
          grad.addColorStop(1, '#6ee7b7');
        } else if (note.tier === 'lower') {
          grad.addColorStop(0, key.isBlack ? '#d97706' : '#f59e0b');
          grad.addColorStop(1, '#fde68a');
        } else {
          grad.addColorStop(0, key.isBlack ? '#0891b2' : '#22d3ee');
          grad.addColorStop(1, '#a5f3fc');
        }

        if (isNow && !isMuted) {
          ctx.shadowColor = note.tier === 'pedal' ? 'rgba(110,231,183,0.82)' : note.tier === 'lower' ? 'rgba(252,211,77,0.82)' : 'rgba(103,232,249,0.85)';
          ctx.shadowBlur = 7 + (this.currentDynamic?.level || 0.66) * 14;
        }

        this._roundRect(ctx, bx, yTop, bw, clippedH, Math.min(5, bw / 3));
        ctx.fillStyle = grad;
        ctx.fill();

        // Key-signature crisp white edge highlight
        if (note.fromKeySig) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }

        // Note letter + subtle finger number inside falling bar
        if (this.showBarLabels && clippedH >= 15 && bw >= 12) {
          ctx.shadowBlur = 0;
          const lbl = formatNoteLabel(note, { showOctave: false, notationStyle: this.notationStyle });
          ctx.fillStyle = '#04101d';
          ctx.font = `800 ${Math.min(11, Math.max(8, Math.floor(bw * 0.45)))}px system-ui, -apple-system, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(lbl, bx + bw / 2, clippedBot - 3);

          if (this.showFingers && clippedH >= 32 && note.finger) {
            const fTxt = note.tier === 'pedal' ? (note.finger === 'heel' ? '○' : '⌃') : String(note.finger);
            ctx.fillStyle = 'rgba(4, 16, 29, 0.72)';
            ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
            ctx.textBaseline = 'top';
            ctx.fillText(fTxt, bx + bw / 2, yTop + 3);
          }
        }

        ctx.restore();
      }
    }

    // 5. Render Subtle Vertical Guide Beams for Active Lower / Pedal notes
    if (this.instrument === 'electone') {
      this._renderDropBeams(ctx);
    }

    // 6. Dynamic Hit Line glow
    const lg = ctx.createLinearGradient(0, wfBot - 3, 0, wfBot + 3);
    lg.addColorStop(0, 'rgba(255,255,255,0)');
    lg.addColorStop(0.5, mood.color);
    lg.addColorStop(1, 'rgba(14,12,26,0.95)');
    ctx.save();
    ctx.globalAlpha = 0.52 + dynLevel * 0.34 + accentFlash * 0.2;
    ctx.fillStyle = lg;
    ctx.fillRect(0, wfBot - 3, W, 6);
    ctx.restore();

    // 6b. Cozy Animated Piano-Companion Cat (perched lightly at the top-left lid edge!)
    if (this.showCat && wfBot >= 96) {
      this._drawCompanionCat(ctx, 52, wfBot - 4, nowMs, accentFlash);
    }

    // 7. Keyboards (3 stacked Electone tiers OR 1 Grand Piano)
    const alteredPcs = this._getKeySigPitchClasses();
    const pulse = 0.55 + 0.45 * Math.sin(nowMs / 160);
    for (const [key, fb] of this.hitFeedback.entries()) {
      fb.alpha -= 0.04;
      if (fb.alpha <= 0) this.hitFeedback.delete(key);
    }

    if (this.instrument === 'electone') {
      this._renderKeyboardTier(ctx, 'upper', this.tierRects.upper, alteredPcs, pulse);
      this._renderKeyboardTier(ctx, 'lower', this.tierRects.lower, alteredPcs, pulse);
      this._renderPedalboard(ctx, this.tierRects.pedal, alteredPcs, pulse);
    } else {
      this._renderKeyboardTier(ctx, 'piano', this.tierRects.upper, alteredPcs, pulse);
    }

    // 8. Crisp Fingering Numbers directly on Keys (no bulky hand/foot silhouettes!)
    if (this.showFingers && this.score) {
      this._renderKeyFingeringNumbers(ctx, currentBeat);
    }

    // 9. Spark & Cute Paw-Print Particles
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.kind === 'paw' ? 0.04 : 0.12;
      p.alpha -= p.kind === 'paw' ? 0.022 : 0.036;
      if (p.alpha <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      if (p.kind === 'paw') {
        // Tiny minimalist 4-pad cat paw print!
        const r = p.size * 0.55;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, r * 1.15, r * 0.9, 0, 0, Math.PI * 2);
        ctx.fill();
        const toes = [[-1.1, -1.05], [-0.38, -1.45], [0.38, -1.45], [1.1, -1.05]];
        for (const [dx, dy] of toes) {
          ctx.beginPath();
          ctx.arc(p.x + dx * r, p.y + dy * r, r * 0.42, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  _drawCompanionCat(ctx, cx, baseY, nowMs, accentFlash) {
    const mood = this.currentDynamic?.mood || { key: 'happy', color: '#fcd34d', glow: 'rgba(252,211,77,0.28)' };
    const t = nowMs / 1000;
    const beatHz = (this.bpm || 87) / 60;
    const bob = this.isPlaying
      ? Math.abs(Math.sin(t * beatHz * Math.PI)) * -(2 + (this.currentDynamic?.level || 0.6) * 3.5)
      : Math.sin(t * 1.6) * -1.2;
    const earTwitch = accentFlash * 0.22;
    const tailSwing = this.isPlaying
      ? Math.sin(t * beatHz * Math.PI * 0.9) * (0.28 + (this.currentDynamic?.level || 0.5) * 0.28)
      : Math.sin(t * 1.1) * 0.14;

    ctx.save();
    ctx.translate(cx, baseY + bob);
    ctx.globalAlpha = 0.9;

    // Soft glowing velvet cushion halo matching live musical dynamic!
    const hGrad = ctx.createRadialGradient(0, -24, 4, 0, -24, 38);
    hGrad.addColorStop(0, mood.glow);
    hGrad.addColorStop(1, 'rgba(14,12,26,0)');
    ctx.fillStyle = hGrad;
    ctx.beginPath();
    ctx.arc(0, -24, 38, 0, Math.PI * 2);
    ctx.fill();

    // Swishing tuxedo tail
    ctx.save();
    ctx.translate(15, -10);
    ctx.rotate(tailSwing);
    ctx.strokeStyle = '#e7d9f2';
    ctx.lineWidth = 4.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(13, -6, 12, -22);
    ctx.stroke();
    ctx.strokeStyle = mood.color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(11, -17);
    ctx.lineTo(12, -22);
    ctx.stroke();
    ctx.restore();

    // Cozy rounded seated body
    ctx.fillStyle = '#f5ede0';
    ctx.beginPath();
    ctx.ellipse(0, -14, 17, 14, 0, 0, Math.PI * 2);
    ctx.fill();
    // Cute soft mocha-lavender scarf/collar with live dynamic bell
    ctx.strokeStyle = mood.color;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-11, -24);
    ctx.quadraticCurveTo(0, -19, 11, -24);
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.arc(0, -20.5, 2.8, 0, Math.PI * 2);
    ctx.fill();

    // Cute paws peeking in front
    ctx.fillStyle = '#fdf8ef';
    ctx.beginPath();
    ctx.ellipse(-6.5, -2.5, 4.5, 2.7, 0, 0, Math.PI * 2);
    ctx.ellipse(6.5, -2.5, 4.5, 2.7, 0, 0, Math.PI * 2);
    ctx.fill();

    // Head (gently tilts on phrasing)
    ctx.save();
    ctx.translate(0, -34);
    ctx.rotate(this.isPlaying ? Math.sin(t * beatHz * Math.PI * 0.5) * 0.08 : 0);

    // Left ear
    ctx.save();
    ctx.rotate(-earTwitch);
    ctx.fillStyle = '#f5ede0';
    ctx.beginPath();
    ctx.moveTo(-13, -4);
    ctx.lineTo(-15, -20);
    ctx.lineTo(-3, -11);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#f4a7b9';
    ctx.beginPath();
    ctx.moveTo(-11.5, -7);
    ctx.lineTo(-12.5, -16);
    ctx.lineTo(-5.5, -11);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Right ear
    ctx.save();
    ctx.rotate(earTwitch);
    ctx.fillStyle = '#f5ede0';
    ctx.beginPath();
    ctx.moveTo(13, -4);
    ctx.lineTo(15, -20);
    ctx.lineTo(3, -11);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#f4a7b9';
    ctx.beginPath();
    ctx.moveTo(11.5, -7);
    ctx.lineTo(12.5, -16);
    ctx.lineTo(5.5, -11);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Head oval
    ctx.fillStyle = '#fdf8ef';
    ctx.beginPath();
    ctx.ellipse(0, 0, 15.5, 12.5, 0, 0, Math.PI * 2);
    ctx.fill();
    // Cute soft calico forehead patch
    ctx.fillStyle = 'rgba(244, 151, 169, 0.42)';
    ctx.beginPath();
    ctx.ellipse(-7, -7, 6.5, 4.5, -0.4, 0, Math.PI * 2);
    ctx.fill();

    // Rosy cheeks
    ctx.fillStyle = mood.key === 'starry' || mood.key === 'bright'
      ? 'rgba(251, 113, 133, 0.55)'
      : 'rgba(244, 167, 185, 0.36)';
    ctx.beginPath();
    ctx.ellipse(-9.5, 3, 2.7, 1.5, 0, 0, Math.PI * 2);
    ctx.ellipse(9.5, 3, 2.7, 1.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Eyes react dynamically to paused / pp / p / mp / mf / f / ff!
    const blinking = (t % 4.6) > 4.44;
    if (!this.isPlaying || mood.key === 'sleepy' || blinking) {
      ctx.strokeStyle = '#2d2238';
      ctx.lineWidth = 1.7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-8.5, 0); ctx.quadraticCurveTo(-5.5, 2.6, -2.5, 0);
      ctx.moveTo(2.5, 0); ctx.quadraticCurveTo(5.5, 2.6, 8.5, 0);
      ctx.stroke();
    } else if (mood.key === 'starry') {
      ctx.fillStyle = '#2d2238';
      ctx.beginPath();
      ctx.arc(-5.5, -0.5, 2.4, 0, Math.PI * 2);
      ctx.arc(5.5, -0.5, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(-4.7, -1.4, 1.0, 0, Math.PI * 2);
      ctx.arc(6.3, -1.4, 1.0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#2d2238';
      ctx.beginPath();
      ctx.arc(-5.5, -0.5, 2.1, 0, Math.PI * 2);
      ctx.arc(5.5, -0.5, 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(-4.8, -1.2, 0.75, 0, Math.PI * 2);
      ctx.arc(6.2, -1.2, 0.75, 0, Math.PI * 2);
      ctx.fill();
    }

    // Nose & tiny :3 smile
    ctx.fillStyle = '#f497a9';
    ctx.beginPath();
    ctx.moveTo(-1.8, 2.2); ctx.lineTo(1.8, 2.2); ctx.lineTo(0, 3.8);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#3b2d47';
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-3.2, 4.4);
    ctx.quadraticCurveTo(-1.6, 6.2, 0, 4.2);
    ctx.quadraticCurveTo(1.6, 6.2, 3.2, 4.4);
    ctx.stroke();

    // Whiskers
    ctx.strokeStyle = 'rgba(59, 45, 71, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-11, 2); ctx.lineTo(-18, 1);
    ctx.moveTo(-11, 4.2); ctx.lineTo(-17.5, 5.2);
    ctx.moveTo(11, 2); ctx.lineTo(18, 1);
    ctx.moveTo(11, 4.2); ctx.lineTo(17.5, 5.2);
    ctx.stroke();

    // Floating musical note (f/ff) or sleepy z (p/paused)
    ctx.fillStyle = mood.color;
    ctx.font = '700 11px Georgia, serif';
    ctx.textAlign = 'center';
    const floatY = -18 - ((t * 14) % 16);
    const floatAlpha = 1 - ((t * 14) % 16) / 16;
    ctx.globalAlpha = 0.72 * floatAlpha;
    if (!this.isPlaying || mood.key === 'sleepy') {
      ctx.fillText('z', 20 + Math.sin(t * 2) * 3, floatY);
    } else if (mood.key === 'starry' || mood.key === 'bright') {
      ctx.fillText('♪', 21 + Math.sin(t * 4) * 3, floatY);
      ctx.fillText('♫', -21 - Math.cos(t * 3.2) * 3, floatY - 4);
    } else {
      ctx.fillText('♪', 20 + Math.sin(t * 2.6) * 3, floatY);
    }

    ctx.restore();
    ctx.restore();
  }

  _renderDropBeams(ctx) {
    const wfBot = this.waterfallBottom;
    for (const tier of ['lower', 'pedal']) {
      const targetRect = this.tierRects[tier];
      if (!targetRect) continue;
      for (const midi of this.activeAuto[tier]) {
        const k = this.keyByMidi.get(midi);
        if (!k) continue;
        ctx.save();
        ctx.fillStyle = tier === 'pedal' ? 'rgba(110, 231, 183, 0.10)' : 'rgba(252, 211, 77, 0.09)';
        ctx.fillRect(k.x + k.w * 0.34, wfBot, k.w * 0.32, targetRect.y - wfBot);
        ctx.restore();
      }
    }
  }

  _renderKeyboardTier(ctx, tierName, rect, alteredPcs, pulse) {
    const isPiano = tierName === 'piano';
    const kbY = rect.y;
    const kbH = rect.h;
    const fifths = this.score?.keyFifths ?? 0;

    // Tier label rail (Electone mode — warm velvet plum matching theme)
    if (!isPiano) {
      ctx.fillStyle = '#171229';
      ctx.fillRect(0, kbY, 30, kbH);
      ctx.fillStyle = rect.accent;
      ctx.fillRect(0, kbY + 6, 3, kbH - 12);
      ctx.font = '800 10px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(rect.label, 16, kbY + kbH / 2);
    }

    const isKeyAuto = (midi) => {
      if (isPiano) {
        if (this.activeAuto.upper.has(midi)) return 'upper';
        if (this.activeAuto.lower.has(midi)) return 'lower';
        return null;
      }
      return this.activeAuto[tierName].has(midi) ? tierName : null;
    };

    const isKeyWaiting = (midi) => this.waitingNotes.some((n) => {
      if (n.midi !== midi) return false;
      if (isPiano) return true;
      return n.tier === tierName;
    });

    // White keys
    for (const k of this.keyLayout) {
      if (k.isBlack) continue;
      const auto = isKeyAuto(k.midi);
      const isUser = this.activeUserMidis.has(k.midi) && (isPiano || this.activeUserMidis.get(k.midi) === tierName);
      const waiting = isKeyWaiting(k.midi);
      const press = (auto || isUser) ? 2.5 : 0;

      const grad = ctx.createLinearGradient(k.x, kbY, k.x, kbY + kbH);
      if (isUser) {
        grad.addColorStop(0, '#ddd6fe');
        grad.addColorStop(1, '#8b5cf6');
      } else if (auto === 'upper') {
        grad.addColorStop(0, '#a5f3fc');
        grad.addColorStop(1, '#06b6d4');
      } else if (auto === 'lower') {
        grad.addColorStop(0, '#fde68a');
        grad.addColorStop(1, '#f59e0b');
      } else {
        grad.addColorStop(0, '#f8fafc');
        grad.addColorStop(0.84, '#eef2f6');
        grad.addColorStop(1, '#cbd5e1');
      }

      ctx.fillStyle = grad;
      this._roundRectBottom(ctx, k.x + 0.5, kbY + press, k.w - 1, kbH - press - 1, 4);
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      const fb = this.hitFeedback.get(`${isPiano ? 'upper' : tierName}:${k.midi}`);
      if (fb) {
        ctx.save();
        ctx.globalAlpha = fb.alpha * 0.4;
        ctx.fillStyle = fb.color;
        ctx.fillRect(k.x + 1, kbY, k.w - 2, kbH - 2);
        ctx.restore();
      }

      if (waiting) {
        ctx.save();
        ctx.strokeStyle = `rgba(167, 139, 250, ${pulse})`;
        ctx.fillStyle = `rgba(167, 139, 250, ${pulse * 0.24})`;
        ctx.lineWidth = 2;
        ctx.fillRect(k.x + 1, kbY + 1, k.w - 2, kbH - 2);
        ctx.strokeRect(k.x + 1, kbY + 1, k.w - 2, kbH - 2);
        ctx.restore();
      }

      // Subtle key labels (keep octave C markers cleanly on BOTH UK and LK!)
      if (this.showKeyLabels && k.w >= 11 && (k.midi % 12 === 0 || (isPiano && k.w >= 14))) {
        const spelled = midiToSpelledNote(k.midi, fifths);
        const txt = formatNoteLabel(spelled, { showOctave: k.midi % 12 === 0, notationStyle: this.notationStyle });
        ctx.fillStyle = (auto || isUser) ? '#141022' : k.midi === 60 ? '#0891b2' : '#6b7280';
        ctx.font = `${k.midi === 60 ? '800' : '600'} ${Math.min(10, Math.max(7.2, Math.floor(k.w * 0.42)))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(txt, k.x + k.w / 2, kbY + kbH - 4);
      }

      const binding = (isPiano || tierName === 'upper') ? this.keyBindings.get(k.midi) : null;
      if (binding && k.w >= 15 && kbH >= 74) {
        ctx.fillStyle = (auto || isUser) ? '#0f172a' : 'rgba(100,116,139,0.72)';
        ctx.font = '700 8px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(binding, k.x + k.w / 2, kbY + kbH - 16);
      }
    }

    // Black keys
    const blackH = kbH * 0.61;
    for (const k of this.keyLayout) {
      if (!k.isBlack) continue;
      const auto = isKeyAuto(k.midi);
      const isUser = this.activeUserMidis.has(k.midi) && (isPiano || this.activeUserMidis.get(k.midi) === tierName);
      const waiting = isKeyWaiting(k.midi);
      const inKeySig = this.showKeySigDots && alteredPcs.has(k.midi % 12);
      const press = (auto || isUser) ? 1.8 : 0;

      const grad = ctx.createLinearGradient(k.x, kbY, k.x, kbY + blackH);
      if (isUser) {
        grad.addColorStop(0, '#a78bfa');
        grad.addColorStop(1, '#6d28d9');
      } else if (auto === 'upper') {
        grad.addColorStop(0, '#22d3ee');
        grad.addColorStop(1, '#0e7490');
      } else if (auto === 'lower') {
        grad.addColorStop(0, '#fbbf24');
        grad.addColorStop(1, '#b45309');
      } else {
        grad.addColorStop(0, '#1e293b');
        grad.addColorStop(1, '#020617');
      }

      ctx.fillStyle = grad;
      this._roundRectBottom(ctx, k.x, kbY + press, k.w, blackH - press, 3);
      ctx.fill();
      ctx.strokeStyle = waiting ? `rgba(196,181,253,${pulse})` : '#020617';
      ctx.lineWidth = waiting ? 2 : 0.8;
      ctx.stroke();

      if (inKeySig && !auto && !isUser) {
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(k.x + k.w / 2, kbY + 8, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  _renderPedalboard(ctx, rect, alteredPcs, pulse) {
    const { y, h } = rect;
    // Sleek dark-walnut Electone Stagea pedalboard chassis
    ctx.fillStyle = '#171226';
    ctx.fillRect(0, y, this.width, h);

    // Left rail badge
    ctx.fillStyle = '#6ee7b7';
    ctx.fillRect(0, y + 6, 3, h - 12);
    ctx.font = '800 10px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PK', 16, y + h / 2);

    // Track pedalboard right edge so we draw a sleek walnut swell-housing panel instead of dead black slots
    let pedalStartX = Infinity;
    let pedalEndX = 0;

    // Authentic 20-key Electone Pedalboard span: C2 (36) .. G3 (55)
    const fifths = this.score?.keyFifths ?? 0;
    for (const k of this.keyLayout) {
      if (k.isBlack || k.midi < 36 || k.midi > 55) continue;
      pedalStartX = Math.min(pedalStartX, k.x);
      pedalEndX = Math.max(pedalEndX, k.x + k.w);
      const active = this.activeAuto.pedal.has(k.midi) || (this.activeUserMidis.get(k.midi) === 'pedal');
      const waiting = this.waitingNotes.some((n) => n.tier === 'pedal' && n.midi === k.midi);

      ctx.fillStyle = active ? '#10b981' : '#3d3028'; // Warm Stagea walnut pedal bar
      this._roundRectBottom(ctx, k.x + 2, y + (active ? 2 : 0), Math.max(4, k.w - 4), h - 3 - (active ? 2 : 0), 3);
      ctx.fill();
      ctx.strokeStyle = waiting ? `rgba(110,231,183,${pulse})` : 'rgba(255,244,230,0.14)';
      ctx.lineWidth = waiting ? 2 : 0.8;
      ctx.stroke();

      if (k.w >= 13) {
        const spelled = midiToSpelledNote(k.midi, fifths);
        ctx.fillStyle = active ? '#0c1614' : '#d6c8bc';
        ctx.font = '700 8px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(formatNoteLabel(spelled, { showOctave: k.midi === 36 || k.midi === 48 }), k.x + k.w / 2, y + h - 4);
      }
    }

    // Raised pedalboard black sharps/flats (shorter ebony foot pedals)
    for (const k of this.keyLayout) {
      if (!k.isBlack || k.midi < 36 || k.midi > 55) continue;
      const active = this.activeAuto.pedal.has(k.midi) || (this.activeUserMidis.get(k.midi) === 'pedal');
      const inKeySig = this.showKeySigDots && alteredPcs.has(k.midi % 12);
      ctx.fillStyle = active ? '#34d399' : '#1e1612';
      this._roundRectBottom(ctx, k.x + 0.5, y + (active ? 1.5 : 0), Math.max(3, k.w - 1), h * 0.58, 3);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      if (inKeySig && !active) {
        ctx.fillStyle = '#67e8f9';
        ctx.beginPath();
        ctx.arc(k.x + k.w / 2, y + 7, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Left wood side-cheek (if keys drop down to C1)
    if (pedalStartX > 36 && Number.isFinite(pedalStartX)) {
      ctx.fillStyle = '#21192d';
      ctx.fillRect(32, y + 2, pedalStartX - 36, h - 4);
    }

    // Right brushed walnut deck + subtle Expression / Swell pedal silhouette (looks authentically Stagea!)
    const rightX = Math.max(34, pedalEndX + 12);
    if (this.width - rightX > 48) {
      const deckGrad = ctx.createLinearGradient(rightX, y, this.width, y + h);
      deckGrad.addColorStop(0, '#221a2f');
      deckGrad.addColorStop(1, '#1a1426');
      ctx.fillStyle = deckGrad;
      this._roundRect(ctx, rightX, y + 3, this.width - rightX - 10, h - 6, 8);
      ctx.fill();
      ctx.strokeStyle = 'rgba(214,194,240,0.12)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Expression pedal indicator silhouette + tiny cozy label
      const swX = rightX + Math.min(90, (this.width - rightX) * 0.25);
      ctx.fillStyle = '#2d243b';
      this._roundRect(ctx, swX, y + 8, 38, h - 16, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(246,199,141,0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();
      const expFill = Math.max(0.18, Math.min(1, this.currentDynamic?.level || 0.6));
      ctx.fillStyle = this.currentDynamic?.mood?.color || '#fcd34d';
      ctx.globalAlpha = 0.55;
      this._roundRect(ctx, swX + 4, y + h - 12 - (h - 24) * expFill, 30, Math.max(3, (h - 24) * expFill), 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.fillStyle = 'rgba(176,163,196,0.58)';
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`SWELL · ${this.currentDynamic?.mark || 'mf'}`, swX + 52, y + h / 2);
    }
  }

  // ==================== CLEAN KEY FINGERING NUMBERS (NO HAND SHAPES) ====================

  _renderKeyFingeringNumbers(ctx, currentBeat) {
    const isElectone = this.instrument === 'electone';
    const whiteW = this.keyLayout.find((k) => !k.isBlack)?.w || 22;
    const badgeR = Math.max(8, Math.min(12.5, whiteW * 0.44));
    const lookaheadBeats = 0.85;

    const allowedTiers = isElectone ? ['upper', 'lower', 'pedal'] : ['upper', 'lower'];

    for (const tier of allowedTiers) {
      if (this.handMode !== 'all' && this.handMode !== tier) continue;
      const rect = isElectone ? this.tierRects[tier] : this.tierRects.upper;
      if (!rect) continue;

      const color = tier === 'pedal' ? '#34d399' : tier === 'lower' ? '#fbbf24' : '#22d3ee';
      const active = [];
      const upcoming = [];
      let nextBeat = null;

      for (const n of this.score.notes) {
        if (n.tier !== tier || !n.finger) continue;
        if (n.startBeat <= currentBeat && currentBeat < n.startBeat + n.durationBeats) {
          active.push(n);
        } else if (n.startBeat > currentBeat && n.startBeat <= currentBeat + lookaheadBeats) {
          if (nextBeat === null || Math.abs(n.startBeat - nextBeat) < 0.04) {
            nextBeat = n.startBeat;
            upcoming.push(n);
          }
        }
      }

      // Faint preview ring for the upcoming finger(s) so player prepares ahead of time
      for (const u of upcoming) {
        if (active.some((a) => a.midi === u.midi)) continue;
        const k = this.keyByMidi.get(u.midi);
        if (!k) continue;
        const x = k.x + k.w / 2;
        const y = tier === 'pedal'
          ? rect.y + rect.h * 0.44
          : rect.y + (k.isBlack ? rect.h * 0.34 : rect.h * 0.66);
        const fTxt = tier === 'pedal' ? (u.pedalPart === 'heel' ? 'H' : 'T') : String(u.finger);
        const alpha = Math.max(0.28, Math.min(0.8, 1 - (u.startBeat - currentBeat) / lookaheadBeats));

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = 'rgba(7, 11, 20, 0.72)';
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(x, y, badgeR * 0.88, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = color;
        ctx.font = `800 ${Math.round(badgeR * 1.05)}px ui-monospace, SFMono-Regular, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fTxt, x, y + 0.5);
        ctx.restore();
      }

      // Crisp solid fingering badge directly on active pressed keys!
      for (const n of active) {
        const k = this.keyByMidi.get(n.midi);
        if (!k) continue;
        const x = k.x + k.w / 2;
        const y = tier === 'pedal'
          ? rect.y + rect.h * 0.44
          : rect.y + (k.isBlack ? rect.h * 0.34 : rect.h * 0.66);
        const fTxt = tier === 'pedal' ? (n.pedalPart === 'heel' ? 'H' : 'T') : String(n.finger);

        ctx.save();
        ctx.shadowColor = 'rgba(2, 6, 23, 0.55)';
        ctx.shadowBlur = 8;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, badgeR, 0, Math.PI * 2);
        ctx.fill();

        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#04101d';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#04101d';
        ctx.font = `900 ${Math.round(badgeR * 1.18)}px ui-monospace, SFMono-Regular, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fTxt, x, y + 0.5);
        ctx.restore();
      }
    }
  }

  _roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  _roundRectBottom(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h - rr);
    ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    ctx.lineTo(x + rr, y + h);
    ctx.arcTo(x, y + h, x, y + h - rr, rr);
    ctx.closePath();
  }
}
