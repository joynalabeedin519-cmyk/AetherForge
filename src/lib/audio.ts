import type { ScaleMode } from '../types';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const SCALE_INTERVALS: Record<Exclude<ScaleMode, 'free'>, number[]> = {
  // E minor pentatonic / classic guitar feel
  pentatonic: [0, 3, 5, 7, 10],
  // E major / C major relative intervals anchored at E (offset 4)
  major: [0, 2, 4, 5, 7, 9, 11],
  // Natural minor
  minor: [0, 2, 3, 5, 7, 8, 10],
};

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToNoteName(freq: number): string {
  const midi = Math.round(69 + 12 * Math.log2(Math.max(20, freq) / 440));
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

export function quantizeFrequency(rawFreq: number, scale: ScaleMode, rootMidi = 40 /* E2 */): { freq: number; note: string } {
  const clamped = Math.max(75, Math.min(1100, rawFreq));
  if (scale === 'free') {
    return { freq: clamped, note: freqToNoteName(clamped) };
  }
  const rawMidi = 69 + 12 * Math.log2(clamped / 440);
  const intervals = SCALE_INTERVALS[scale];
  let bestMidi = Math.round(rawMidi);
  let bestDiff = Infinity;

  const minOct = Math.floor((rawMidi - rootMidi) / 12) - 1;
  for (let oct = minOct; oct <= minOct + 2; oct++) {
    for (const iv of intervals) {
      const candidate = rootMidi + oct * 12 + iv;
      const diff = Math.abs(candidate - rawMidi);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestMidi = candidate;
      }
    }
  }
  const freq = midiToFreq(bestMidi);
  return { freq, note: freqToNoteName(freq) };
}

class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private enabled = true;
  private lastPluckTime = 0;

  public setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? 0.85 : 0.0, this.ctx.currentTime, 0.04);
    }
  }

  public unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.enabled ? 0.85 : 0;

      // Subtle studio limiter/compressor
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.005;
      comp.release.value = 0.14;

      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);

      // Build lightweight algorithmic studio reverb impulse
      this.reverbNode = this.ctx.createConvolver();
      this.reverbGain = this.ctx.createGain();
      this.reverbGain.gain.value = 0.24;
      const irLen = Math.floor(this.ctx.sampleRate * 1.45);
      const irBuf = this.ctx.createBuffer(2, irLen, this.ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = irBuf.getChannelData(ch);
        for (let i = 0; i < irLen; i++) {
          const env = Math.pow(1 - i / irLen, 2.8);
          data[i] = (Math.random() * 2 - 1) * env * 0.45;
        }
      }
      this.reverbNode.buffer = irBuf;
      this.reverbNode.connect(this.reverbGain);
      this.reverbGain.connect(this.masterGain);

      // Shared white noise buffer for impacts
      const nLen = this.ctx.sampleRate * 0.8;
      this.noiseBuffer = this.ctx.createBuffer(1, nLen, this.ctx.sampleRate);
      const nData = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < nLen; i++) {
        nData[i] = Math.random() * 2 - 1;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  /**
   * Realistic Acoustic Guitar Synthesis (Extended Karplus-Strong with fractional delay interpolation
   * for exact concert-pitch tuning + dreadnought body resonance EQ + subtle wood attack thump).
   * lengthNorm: 0 (short/bright treble steel string) -> 1 (long/deep warm wound bass string)
   */
  public pluckString(freq: number, velocity = 0.8, lengthNorm = 0.5) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;
    if (now - this.lastPluckTime < 0.016) return;
    this.lastPluckTime = now;

    const sr = this.ctx.sampleRate;
    const safeFreq = Math.max(70, Math.min(1250, freq));
    // Exact floating-point period for dead-accurate guitar tuning (no sharp/flat rounding!)
    const exactPeriod = sr / safeFreq;
    const bufLen = Math.ceil(exactPeriod) + 4;

    const vel = Math.max(0.25, Math.min(1.0, velocity));
    const duration = 2.1 + lengthNorm * 2.2;
    const totalSamples = Math.floor(sr * duration);
    const buffer = this.ctx.createBuffer(1, totalSamples, sr);
    const output = buffer.getChannelData(0);

    // Seed delay line with realistic pick/finger pluck shape + comb-filtered pluck position
    const line = new Float32Array(bufLen);
    const intPeriod = Math.max(8, Math.floor(exactPeriod));
    const pickPos = 0.16 + (1 - lengthNorm) * 0.10; // ~1/5th along string like real soundhole pluck
    const pickSamples = Math.max(2, Math.floor(intPeriod * pickPos));

    // Smooth noise burst shaped by pick warmth (no harsh digital hiss)
    let lpState = 0;
    const initBrightness = 0.34 + (1 - lengthNorm) * 0.38 + vel * 0.16;
    const temp = new Float32Array(intPeriod);
    let mean = 0;
    for (let i = 0; i < intPeriod; i++) {
      const white = Math.random() * 2 - 1;
      // Triangular pluck envelope overlay gives authentic hollow nylon/steel guitar body
      const tri =
        i < pickSamples ? i / pickSamples : (intPeriod - i) / Math.max(1, intPeriod - pickSamples);
      lpState = lpState * (1 - initBrightness) + white * initBrightness;
      temp[i] = lpState * 0.72 + (tri - 0.5) * 0.55;
      mean += temp[i];
    }
    mean /= intPeriod;
    for (let i = 0; i < intPeriod; i++) {
      line[i] = (temp[i] - mean) * (0.7 + vel * 0.45);
    }

    // Apply subtle pluck-position comb filter for unmistakably real guitar harmonic balance
    for (let i = intPeriod - 1; i >= pickSamples; i--) {
      line[i] -= 0.42 * line[i - pickSamples];
    }

    // Extended Karplus-Strong loop with exact linear fractional delay & frequency-aware damping
    // Longer/lower strings sustain longer; treble strings decay cleanly like real bronze/steel strings
    const decay = 0.9905 + lengthNorm * 0.0068; // ~0.9905 .. 0.9973
    const damp = 0.48 + lengthNorm * 0.09; // warm treble roll-off each cycle
    let writeIdx = 0;
    let lastOut = 0;
    let dcX = 0;
    let dcY = 0;

    for (let i = 0; i < totalSamples; i++) {
      // Exact fractional read pointer
      let readPos = writeIdx - exactPeriod;
      while (readPos < 0) readPos += bufLen;
      const r0 = Math.floor(readPos) % bufLen;
      const r1 = (r0 + 1) % bufLen;
      const frac = readPos - Math.floor(readPos);

      const sample = line[r0] + (line[r1] - line[r0]) * frac;
      // Subtle gentle string stiffness smoothing
      const filtered = (sample * damp + lastOut * (1 - damp)) * decay;
      lastOut = sample;
      line[writeIdx] = filtered;
      writeIdx = (writeIdx + 1) % bufLen;

      // Tiny DC blocker keeps chords crystal clean
      const out = sample - dcX + 0.995 * dcY;
      dcX = sample;
      dcY = out;
      output[i] = out;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    // Authentic Dreadnought Acoustic Guitar Body Resonance Filter Bank
    const airRes = this.ctx.createBiquadFilter(); // Soundhole Helmholtz air resonance
    airRes.type = 'peaking';
    airRes.frequency.value = 104;
    airRes.Q.value = 2.0;
    airRes.gain.value = 4.5 + lengthNorm * 2.5;

    const topWood = this.ctx.createBiquadFilter(); // Spruce soundboard warmth
    topWood.type = 'peaking';
    topWood.frequency.value = 215;
    topWood.Q.value = 2.4;
    topWood.gain.value = 4.2;

    const midCut = this.ctx.createBiquadFilter(); // Scoops boxy synth mids for silky studio tone
    midCut.type = 'peaking';
    midCut.frequency.value = 680;
    midCut.Q.value = 1.1;
    midCut.gain.value = -2.2;

    const sparkle = this.ctx.createBiquadFilter(); // Real bronze/steel string finger presence
    sparkle.type = 'peaking';
    sparkle.frequency.value = 2750;
    sparkle.Q.value = 1.1;
    sparkle.gain.value = 2.8 + vel * 2.0;

    const toneLp = this.ctx.createBiquadFilter();
    toneLp.type = 'lowpass';
    toneLp.frequency.value = 4200 + (1 - lengthNorm) * 2600 + vel * 1400;
    toneLp.Q.value = 0.7;

    const gain = this.ctx.createGain();
    const peak = Math.min(0.75, 0.36 + vel * 0.34);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0007, now + duration);

    src.connect(airRes);
    airRes.connect(topWood);
    topWood.connect(midCut);
    midCut.connect(sparkle);
    sparkle.connect(toneLp);
    toneLp.connect(gain);
    gain.connect(this.masterGain);
    if (this.reverbNode) {
      gain.connect(this.reverbNode);
    }
    src.start(now);

    // Subtle wooden guitar body attack thump for authentic tactile realism
    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(118 + (1 - lengthNorm) * 35, now);
    thump.frequency.exponentialRampToValueAtTime(62, now + 0.055);
    thumpGain.gain.setValueAtTime(0.065 * vel, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.065);
    thump.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    thump.start(now);
    thump.stop(now + 0.07);
  }

  /** Soft holographic chime for 3D drawing / anchoring */
  public playDrawBlip(pitchNorm = 0.5, isSnap = false) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isSnap ? 'triangle' : 'sine';
    const base = isSnap ? 520 : 340 + pitchNorm * 320;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * (isSnap ? 1.5 : 1.12), now + 0.08);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.14);
    osc.connect(gain);
    gain.connect(this.masterGain);
    if (this.reverbNode) gain.connect(this.reverbNode);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  public playLaser(side: 'A' | 'B') {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = side === 'A' ? 'sawtooth' : 'square';
    const f0 = side === 'A' ? 780 : 620;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.12);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1800;

    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.13);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playCannon() {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(175, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.24);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.26);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.27);

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 600;
      f.Q.value = 1.1;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.14, now);
      ng.gain.exponentialRampToValueAtTime(0.0005, now + 0.14);
      n.connect(f);
      f.connect(ng);
      ng.connect(this.masterGain);
      n.start(now);
      n.stop(now + 0.15);
    }
  }

  public playImpact(heavy = false) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(heavy ? 1100 : 1900, now);
      f.frequency.exponentialRampToValueAtTime(heavy ? 120 : 280, now + (heavy ? 0.55 : 0.18));
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(heavy ? 0.34 : 0.12, now);
      ng.gain.exponentialRampToValueAtTime(0.0005, now + (heavy ? 0.58 : 0.2));
      n.connect(f);
      f.connect(ng);
      ng.connect(this.masterGain);
      if (this.reverbNode) ng.connect(this.reverbNode);
      n.start(now);
      n.stop(now + (heavy ? 0.6 : 0.22));
    }

    if (heavy) {
      const boom = this.ctx.createOscillator();
      const bg = this.ctx.createGain();
      boom.type = 'triangle';
      boom.frequency.setValueAtTime(110, now);
      boom.frequency.exponentialRampToValueAtTime(28, now + 0.45);
      bg.gain.setValueAtTime(0.32, now);
      bg.gain.exponentialRampToValueAtTime(0.0005, now + 0.48);
      boom.connect(bg);
      bg.connect(this.masterGain);
      boom.start(now);
      boom.stop(now + 0.5);
    }
  }

  public playVictory() {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const chord = [329.63, 415.3, 493.88, 659.25]; // E major lush triad + octave
    chord.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const t = now + i * 0.08;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0006, t + 1.15);
      osc.connect(gain);
      gain.connect(this.masterGain);
      if (this.reverbNode) gain.connect(this.reverbNode);
      osc.start(t);
      osc.stop(t + 1.2);
    });
  }

  public playFightStart() {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    [164.81, 246.94, 329.63].forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(300, now);
      filter.frequency.exponentialRampToValueAtTime(2200, now + 0.28);
      osc.frequency.setValueAtTime(freq, now + idx * 0.02);
      gain.gain.setValueAtTime(0.09, now + idx * 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.65);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      if (this.reverbNode) gain.connect(this.reverbNode);
      osc.start(now + idx * 0.02);
      osc.stop(now + 0.68);
    });
  }
}

export const audioEngine = new StudioAudioEngine();
