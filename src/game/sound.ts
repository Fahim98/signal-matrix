/**
 * Lightweight zero-dependency Web Audio synthesizer for tactile optical feedback.
 * Lazily initializes AudioContext on the first user interaction to satisfy browser autoplay rules.
 */
class SoundEngine {
  private ctx: AudioContext | null = null;
  public muted = false;

  /** Retrieves or creates the shared AudioContext; returns null when muted or in SSR/tests. */
  private getContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  /** Plays a single enveloped oscillator tone with smooth attack/release to prevent clicks. */
  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType,
    gainVal: number,
    delay = 0
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    // Rapid exponential ramp avoids audible DC pops when starting/stopping oscillators.
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  /** Crisp two-note chime when placing a new optical node. */
  playPlace(): void {
    this.playTone(520, 0.07, 'triangle', 0.08);
    this.playTone(780, 0.06, 'sine', 0.04, 0.02);
  }

  /** Quick single-tone tick when cycling/rotating an existing node. */
  playRotate(): void {
    this.playTone(620, 0.06, 'sine', 0.07);
  }

  /** Soft low tap when erasing or resetting nodes. */
  playRemove(): void {
    this.playTone(300, 0.08, 'triangle', 0.06);
  }

  /** Harsh descending buzz when a laser strikes an Overload Mine. */
  playHazard(): void {
    this.playTone(140, 0.22, 'sawtooth', 0.09);
    this.playTone(105, 0.26, 'square', 0.05, 0.06);
  }

  /** Ascending arpeggio on matrix completion (4-note C major octave chord for optimal 3-bolt runs). */
  playWin(isOptimal: boolean): void {
    const notes = isOptimal ? [523.25, 659.25, 783.99, 1046.5] : [440, 554.37, 659.25];
    notes.forEach((n, idx) => {
      this.playTone(n, 0.28, 'sine', 0.09, idx * 0.07);
    });
  }
}

export const sound = new SoundEngine();
