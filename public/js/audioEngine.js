/**
 * Concert-Hall Web Audio Engine — Real Sampled Yamaha C5 Grand Piano (Salamander Grand, CC-BY 3.0)
 * Loads 30 locally-served stereo acoustic grand piano samples across A0–C8
 * (sampled every minor 3rd so pitch shifting is at most ±1 semitone!), with:
 *   - Authentic stereo keyboard panning (bass left -> treble right)
 *   - Velocity-sensitive felt/brightness dynamic filter
 *   - Warm concert-hall early-reflection convolution reverb
 *   - Natural piano damper release curve (zero robotic cutoff!)
 *   - Distinct Electone voices: Concert Grand, Grand + Strings, Drawbar Organ, Strings, Pedal Bass
 */

import { midiToFreq } from './musicTheory.js';

const SALAMANDER_SAMPLES = [
  [21, 'A0'],  [24, 'C1'],  [27, 'Ds1'], [30, 'Fs1'],
  [33, 'A1'],  [36, 'C2'],  [39, 'Ds2'], [42, 'Fs2'],
  [45, 'A2'],  [48, 'C3'],  [51, 'Ds3'], [54, 'Fs3'],
  [57, 'A3'],  [60, 'C4'],  [63, 'Ds4'], [66, 'Fs4'],
  [69, 'A4'],  [72, 'C5'],  [75, 'Ds5'], [78, 'Fs5'],
  [81, 'A5'],  [84, 'C6'],  [87, 'Ds6'], [90, 'Fs6'],
  [93, 'A6'],  [96, 'C7'],  [99, 'Ds7'], [102, 'Fs7'],
  [105, 'A7'], [108, 'C8'],
];

// Prioritize central playing octaves first so playback sounds grand almost immediately
const LOAD_ORDER = [...SALAMANDER_SAMPLES].sort((a, b) => Math.abs(a[0] - 64) - Math.abs(b[0] - 64));

export class PianoAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.activeVoices = new Map();
    this.buffers = new Map(); // midi -> AudioBuffer
    this.samplesPromise = null;
    this.samplesReady = false;
    this.loadedCount = 0;

    this.volume = 0.78;
    this.muted = false;
    this.instrument = 'electone'; // 'electone' | 'piano'
    this.upperVoice = 'grand';    // 'grand' | 'stagea' | 'organ' | 'strings'
    this.onSamplesProgress = null;
    this.scheduledVoices = [];
    this.scheduledByKey = new Map();
  }

  setInstrument(mode) {
    this.instrument = mode === 'piano' ? 'piano' : 'electone';
    if (this.wetGain && this.ctx) {
      // Slightly lusher concert hall bloom in Piano mode
      this.wetGain.gain.setTargetAtTime(this.instrument === 'piano' ? 0.34 : 0.28, this.ctx.currentTime, 0.08);
    }
  }

  setUpperVoice(voice) {
    if (['grand', 'stagea', 'organ', 'strings'].includes(voice)) {
      this.upperVoice = voice;
    }
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;

      // Gentle transparent mastering compressor so thick chords bloom warmly without pumping
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -8;
      comp.knee.value = 26;
      comp.ratio.value = 1.9;
      comp.attack.value = 0.015;
      comp.release.value = 0.34;

      // Subtle warm soundboard EQ shelf
      const warmShelf = this.ctx.createBiquadFilter();
      warmShelf.type = 'lowshelf';
      warmShelf.frequency.value = 180;
      warmShelf.gain.value = 2.0;

      this.dryGain = this.ctx.createGain();
      this.dryGain.gain.value = 0.78;

      this.wetGain = this.ctx.createGain();
      this.wetGain.gain.value = this.instrument === 'piano' ? 0.38 : 0.31;

      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this._createConcertHallIR(2.35, 2.45);

      this.dryGain.connect(warmShelf);
      this.convolver.connect(this.wetGain);
      this.wetGain.connect(warmShelf);
      warmShelf.connect(comp);
      comp.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.preloadSamples();
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  preloadSamples() {
    if (this.samplesPromise || !this.ctx) return this.samplesPromise;
    const ctx = this.ctx;

    const fetchOne = async ([midi, name]) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const res = await fetch(`./audio/salamander/${name}.mp3`);
          if (res.ok) {
            const arr = await res.arrayBuffer();
            const buf = await ctx.decodeAudioData(arr);
            this.buffers.set(midi, buf);
            this.loadedCount += 1;
            if (this.onSamplesProgress) {
              this.onSamplesProgress(this.loadedCount, SALAMANDER_SAMPLES.length);
            }
            return;
          }
        } catch {
          // Retry once on transient network/CDN error
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
      }
    };

    // Fetch in small batches to avoid bursting static CDNs like GitHub Pages
    const queue = [...LOAD_ORDER];
    const workerCount = 6;
    const workers = Array.from({ length: workerCount }, async () => {
      while (queue.length) {
        const next = queue.shift();
        if (next) await fetchOne(next);
      }
    });

    this.samplesPromise = Promise.all(workers).then(() => {
      this.samplesReady = this.buffers.size >= 8;
    });
    return this.samplesPromise;
  }

  /**
   * Generates a silky, warm classical recital-hall impulse response
   * with discrete early reflections and a smooth low-passed decay tail.
   */
  _createConcertHallIR(durationSec, decay) {
    const rate = this.ctx.sampleRate;
    const length = Math.floor(rate * durationSec);
    const buffer = this.ctx.createBuffer(2, length, rate);

    const earlyDelaysMs = [11, 18, 26, 37, 49, 64];
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buffer.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i += 1) {
        const t = i / length;
        const env = Math.pow(1 - t, decay) * (1 - Math.exp(-i / (rate * 0.015)));
        const white = Math.random() * 2 - 1;
        // One-pole lowpass darkening makes hall reverb velvety instead of metallic/hissy
        const alpha = 0.24 - 0.14 * t;
        lp += alpha * (white - lp);
        data[i] = lp * env * 0.72;
      }
      // Subtle stereo early reflections (offset slightly between L & R ears)
      earlyDelaysMs.forEach((ms, idx) => {
        const pos = Math.floor(((ms + (ch === 1 ? 3.2 : 0)) / 1000) * rate);
        if (pos < length) {
          data[pos] += (0.28 / (idx + 1.3)) * (idx % 2 === 0 ? 1 : -1);
        }
      });
    }
    return buffer;
  }

  _findNearestSample(midi) {
    if (this.buffers.size === 0) return null;
    let bestMidi = null;
    let bestDist = Infinity;
    for (const keyMidi of this.buffers.keys()) {
      const d = Math.abs(keyMidi - midi);
      if (d < bestDist) {
        bestDist = d;
        bestMidi = keyMidi;
      }
    }
    return bestMidi !== null ? { sampleMidi: bestMidi, buffer: this.buffers.get(bestMidi) } : null;
  }

  _createPanNode(ctx, midi) {
    if (!ctx.createStereoPanner) return null;
    const pan = ctx.createStereoPanner();
    // Classic grand piano seated perspective: A0 slightly left, C4 center, C8 slightly right
    const norm = (midi - 60) / 48;
    pan.pan.value = Math.max(-0.48, Math.min(0.48, norm * 0.44));
    return pan;
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, Number(val) || 0));
    if (this.masterGain && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
  }

  playNote(midi, { durationSec = null, velocity = 0.76, voiceKey = null, tier = 'upper', delaySec = 0, whenSec = null, accented = false } = {}) {
    const ctx = this.ensureContext();
    const now = Number.isFinite(whenSec)
      ? Math.max(ctx.currentTime, whenSec)
      : ctx.currentTime + Math.max(0, delaySec);

    if (voiceKey && this.activeVoices.has(voiceKey)) {
      this.activeVoices.get(voiceKey).stop(ctx.currentTime);
      this.activeVoices.delete(voiceKey);
    }

    let voice;
    const hasSample = this.buffers.size > 0;
    // Soft p/mp gets extra mellow warmth & longer gentle bloom; accented f/ff gets crisp bite
    const dynMellow = velocity < 0.48;
    const isGrandAcoustic = this.instrument === 'piano' || this.upperVoice === 'grand';
    const relTime = accented
      ? (isGrandAcoustic ? 0.56 : 0.38)
      : dynMellow
        ? (isGrandAcoustic ? 1.05 : 0.72)
        : (isGrandAcoustic ? 0.78 : 0.54);

    if (this.instrument === 'piano') {
      voice = hasSample
        ? this._playSampledGrand(ctx, now, midi, velocity, { mellow: tier !== 'upper' || dynMellow, releaseSec: relTime })
        : this._synthWarmFallback(ctx, now, midi, velocity);
    } else if (tier === 'pedal') {
      voice = hasSample
        ? this._playSampledPedal(ctx, now, midi, velocity)
        : this._synthPedalFallback(ctx, now, midi, velocity);
    } else if (tier === 'lower') {
      voice = hasSample
        ? this._playSampledGrand(ctx, now, midi, velocity, { mellow: true, releaseSec: relTime * 0.94 })
        : this._synthWarmFallback(ctx, now, midi, velocity * 0.85);
    } else if (this.upperVoice === 'organ') {
      voice = this._synthElectoneOrgan(ctx, now, midi, velocity);
    } else if (this.upperVoice === 'strings') {
      voice = this._synthLushStrings(ctx, now, midi, velocity);
    } else if (this.upperVoice === 'stagea') {
      voice = hasSample
        ? this._playGrandWithStrings(ctx, now, midi, velocity)
        : this._synthWarmFallback(ctx, now, midi, velocity);
    } else {
      // Default: pure real stereo Concert Grand (Salamander Yamaha C5)!
      voice = hasSample
        ? this._playSampledGrand(ctx, now, midi, velocity, { mellow: dynMellow, releaseSec: relTime })
        : this._synthWarmFallback(ctx, now, midi, velocity);
    }

    if (durationSec !== null && durationSec !== undefined) {
      // Acoustic half-damper sustain: arpeggios and melodies flow seamlessly with zero choppy gaps!
      const legatoTail = accented
        ? (isGrandAcoustic ? 0.16 : 0.08)
        : dynMellow
          ? (isGrandAcoustic ? 0.50 : 0.28)
          : (tier === 'upper' ? (isGrandAcoustic ? 0.34 : 0.18) : (isGrandAcoustic ? 0.28 : 0.14));
      const holdSec = Math.max(isGrandAcoustic ? 0.26 : 0.16, durationSec + legatoTail);
      const stopAt = now + holdSec;

      // Same-key re-strike damping (just like a real grand piano damper catching the string
      // right before the hammer hits again — eliminates phasing/mud on rapid repeated notes!)
      const strikeKey = `${tier}:${midi}`;
      const prevEntry = this.scheduledByKey.get(strikeKey);
      if (prevEntry && prevEntry.endAt > now && prevEntry.startAt < now) {
        prevEntry.voice?.forceFade?.(Math.max(ctx.currentTime, now - 0.004), 0.075);
      }

      voice.stop(stopAt);
      const entry = { voice, startAt: now, endAt: stopAt + relTime };
      this.scheduledByKey.set(strikeKey, entry);
      this.scheduledVoices.push(entry);
      // Prune expired voices and gently cap polyphony so fast passages stay clean & crisp
      if (this.scheduledVoices.length > 48) {
        const nowClock = ctx.currentTime;
        this.scheduledVoices = this.scheduledVoices.filter((v) => v.endAt > nowClock);
        while (this.scheduledVoices.length > 52) {
          const oldest = this.scheduledVoices.shift();
          oldest?.voice?.forceFade?.(nowClock, 0.16);
        }
      }
    } else if (voiceKey) {
      this.activeVoices.set(voiceKey, voice);
    }
    return voice;
  }

  _playSampledGrand(ctx, now, midi, velocity, { mellow = false, releaseSec = 0.44 } = {}) {
    const nearest = this._findNearestSample(midi);
    const src = ctx.createBufferSource();
    src.buffer = nearest.buffer;
    src.playbackRate.value = Math.pow(2, (midi - nearest.sampleMidi) / 12);

    const v = Math.max(0.1, Math.min(1.0, velocity));
    // True piano hammer brightness: whisper p sounds warm felt-mellow (~1.3 kHz),
    // while ff rings bright and open (~14 kHz)!
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const baseCut = mellow
      ? 900 + Math.pow(v, 1.4) * 5200
      : 1200 + Math.pow(v, 1.35) * 12800;
    const pitchLift = Math.max(0, (midi - 48) * 70);
    filter.frequency.setValueAtTime(Math.min(19000, baseCut + pitchLift), now);
    filter.Q.value = 0.55;

    // True ~16 dB concert grand dynamic curve (p clearly hushed, ff clearly roaring!)
    const gainNode = ctx.createGain();
    const amp = Math.min(1.18, Math.pow(v, 1.55) * (mellow ? 0.88 : 1.14));
    // Gentle de-click attack envelope on EVERY velocity so loud hits never pop
    const attackSec = v < 0.42 ? 0.015 : 0.004;
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(amp, now + attackSec);

    const pan = this._createPanNode(ctx, midi);

    src.connect(filter);
    filter.connect(gainNode);
    if (pan) {
      gainNode.connect(pan);
      pan.connect(this.dryGain);
      pan.connect(this.convolver);
    } else {
      gainNode.connect(this.dryGain);
      gainNode.connect(this.convolver);
    }

    src.start(now);

    let stopped = false;
    const smoothRelease = (when, dur) => {
      const t = Math.max(ctx.currentTime, when);
      try {
        gainNode.gain.cancelScheduledValues(t);
        // setTargetAtTime decays smoothly from the EXACT live sample envelope — ZERO snap/pop/bump!
        gainNode.gain.setTargetAtTime(0.0001, t, Math.max(0.03, dur / 4.2));
        src.stop(t + dur + 0.14);
      } catch {
        // Ignore already stopped source
      }
    };
    return {
      stop: (when = ctx.currentTime) => {
        if (stopped) return;
        stopped = true;
        smoothRelease(when, releaseSec);
      },
      forceFade: (when = ctx.currentTime, dur = 0.14) => {
        stopped = true;
        smoothRelease(when, dur);
      },
    };
  }

  _playGrandWithStrings(ctx, now, midi, velocity) {
    const piano = this._playSampledGrand(ctx, now, midi, velocity, { mellow: false, releaseSec: 0.72 });
    const strings = this._synthLushStrings(ctx, now, midi, velocity * 0.34);
    return {
      stop: (when) => {
        piano.stop(when);
        strings.stop(when);
      },
      forceFade: (when, dur) => {
        piano.forceFade?.(when, dur);
        strings.forceFade?.(when, dur);
      },
    };
  }

  _playSampledPedal(ctx, now, midi, velocity) {
    const grandBass = this._playSampledGrand(ctx, now, midi, velocity * 0.72, { mellow: true, releaseSec: 0.56 });
    const freq = midiToFreq(midi);
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq * 0.5, now); // Clean subtle 16' pedal warmth (never muddy!)
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(185, now);
    const sg = ctx.createGain();
    const peak = Math.min(0.08, 0.055 * velocity);
    sg.gain.setValueAtTime(0.0001, now);
    sg.gain.linearRampToValueAtTime(peak, now + 0.022);
    sg.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.55), now + 0.36);
    sub.connect(lp);
    lp.connect(sg);
    sg.connect(this.dryGain);
    sub.start(now);

    let stopped = false;
    const smoothSub = (when, dur) => {
      const t = Math.max(ctx.currentTime, when);
      try {
        sg.gain.cancelScheduledValues(t);
        sg.gain.setTargetAtTime(0.0001, t, Math.max(0.03, dur / 4));
        sub.stop(t + dur + 0.08);
      } catch {
        // Ignore
      }
    };
    return {
      stop: (when = ctx.currentTime) => {
        if (stopped) return;
        stopped = true;
        grandBass.stop(when);
        smoothSub(when, 0.34);
      },
      forceFade: (when = ctx.currentTime, dur = 0.14) => {
        stopped = true;
        grandBass.forceFade?.(when, dur);
        smoothSub(when, dur);
      },
    };
  }

  _synthLushStrings(ctx, now, midi, velocity) {
    const freq = midiToFreq(midi);
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(4200, freq * 3.4), now);

    const peak = Math.min(0.24, 0.08 + velocity * 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.12);

    const o1 = ctx.createOscillator();
    o1.type = 'sawtooth';
    o1.frequency.setValueAtTime(freq * 0.996, now);
    const o2 = ctx.createOscillator();
    o2.type = 'sawtooth';
    o2.frequency.setValueAtTime(freq * 1.004, now);

    o1.connect(filter);
    o2.connect(filter);
    filter.connect(gain);
    gain.connect(this.convolver);
    gain.connect(this.dryGain);

    o1.start(now);
    o2.start(now);
    let stopped = false;
    return {
      stop: (when = ctx.currentTime) => {
        if (stopped) return;
        stopped = true;
        const t = Math.max(ctx.currentTime, when);
        try {
          gain.gain.cancelScheduledValues(t);
          gain.gain.setTargetAtTime(0.0001, t, 0.11);
          o1.stop(t + 0.52);
          o2.stop(t + 0.52);
        } catch {
          // Ignore
        }
      },
      forceFade: (when = ctx.currentTime, dur = 0.16) => {
        stopped = true;
        const t = Math.max(ctx.currentTime, when);
        try {
          gain.gain.cancelScheduledValues(t);
          gain.gain.setTargetAtTime(0.0001, t, Math.max(0.02, dur / 4));
          o1.stop(t + dur + 0.06);
          o2.stop(t + dur + 0.06);
        } catch {
          // Ignore
        }
      },
    };
  }

  _synthElectoneOrgan(ctx, now, midi, velocity) {
    const freq = midiToFreq(midi);
    const gain = ctx.createGain();
    const peak = Math.min(0.24, 0.11 + velocity * 0.12);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.015);

    const ratios = [0.5, 1, 2, 3];
    const weights = [0.22, 0.5, 0.24, 0.08];
    const oscs = ratios.map((r, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(freq * r, now);
      const g = ctx.createGain();
      g.gain.value = weights[i];
      o.connect(g);
      g.connect(gain);
      o.start(now);
      return o;
    });
    gain.connect(this.dryGain);
    gain.connect(this.convolver);
    let stopped = false;
    return {
      stop: (when = ctx.currentTime) => {
        if (stopped) return;
        stopped = true;
        const t = Math.max(ctx.currentTime, when);
        try {
          gain.gain.cancelScheduledValues(t);
          gain.gain.setValueAtTime(Math.max(0.0004, gain.gain.value), t);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
          oscs.forEach((o) => o.stop(t + 0.14));
        } catch {
          // Ignore
        }
      },
    };
  }

  _synthWarmFallback(ctx, now, midi, velocity) {
    const freq = midiToFreq(midi);
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(4800, freq * 4), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 1.8), now + 0.6);

    const peak = 0.2 * velocity;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 1.8);

    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(freq, now);
    o.connect(filter);
    filter.connect(gain);
    gain.connect(this.dryGain);
    gain.connect(this.convolver);
    o.start(now);
    let stopped = false;
    return {
      stop: (when = ctx.currentTime) => {
        if (stopped) return;
        stopped = true;
        const t = Math.max(ctx.currentTime, when);
        try {
          gain.gain.cancelScheduledValues(t);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
          o.stop(t + 0.28);
        } catch {
          // Ignore
        }
      },
    };
  }

  _synthPedalFallback(ctx, now, midi, velocity) {
    return this._synthWarmFallback(ctx, now, midi, velocity * 0.9);
  }

  noteOff(voiceKey) {
    if (!this.ctx || !this.activeVoices.has(voiceKey)) return;
    this.activeVoices.get(voiceKey).stop(this.ctx.currentTime);
    this.activeVoices.delete(voiceKey);
  }

  stopAll() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const v of this.activeVoices.values()) {
      v.forceFade ? v.forceFade(now, 0.12) : v.stop(now);
    }
    this.activeVoices.clear();
    for (const entry of this.scheduledVoices) {
      entry.voice?.forceFade ? entry.voice.forceFade(now, 0.14) : entry.voice?.stop(now);
    }
    this.scheduledVoices = [];
    this.scheduledByKey.clear();
  }

  playMetronomeClick(isAccent = false, whenSec = null) {
    const ctx = this.ensureContext();
    const now = Number.isFinite(whenSec) ? Math.max(ctx.currentTime, whenSec) : ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isAccent ? 1280 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(isAccent ? 640 : 440, now + 0.03);
    gain.gain.setValueAtTime(isAccent ? 0.14 : 0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.045);
  }
}
