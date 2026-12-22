export const ANALYSIS_RATE = 44100;

export interface Signal {
  channels: Float32Array[];
  sampleRate: number;
  name: string;
}

function offline(channels: number, length: number, rate: number) {
  const Ctor =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  return new Ctor(channels, Math.max(1, length), rate);
}

function bufferToChannels(buf: AudioBuffer): Float32Array[] {
  const out: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) out.push(buf.getChannelData(c).slice());
  return out;
}

/** Decode any browser-supported audio file, resampled to `rate`. */
export async function decodeToRate(data: ArrayBuffer, rate: number): Promise<Float32Array[]> {
  const probe = offline(1, 1, rate);
  const buf = await probe.decodeAudioData(data.slice(0));
  if (Math.abs(buf.sampleRate - rate) < 1) return bufferToChannels(buf);
  return resampleBuffer(buf, rate);
}

async function resampleBuffer(buf: AudioBuffer, rate: number): Promise<Float32Array[]> {
  const length = Math.ceil((buf.duration * rate));
  const ctx = offline(Math.min(2, buf.numberOfChannels), length, rate);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  const rendered = await ctx.startRendering();
  return bufferToChannels(rendered);
}

/** Resample raw channel data (used to feed LAME a rate its bitrate supports). */
export async function resampleChannels(
  channels: Float32Array[], from: number, to: number,
): Promise<Float32Array[]> {
  if (from === to) return channels;
  const src = offline(channels.length, channels[0].length, from);
  const buf = src.createBuffer(channels.length, channels[0].length, from);
  for (let c = 0; c < channels.length; c++) buf.copyToChannel(new Float32Array(channels[c]), c);
  return resampleBuffer(buf, to);
}

/**
 * LAME — including this JS port — picks the MPEG version and output sample rate
 * itself, downsampling internally at low bitrates. So we normally hand it the
 * analysis rate untouched and let it decide, exactly as the paper's command-line
 * LAME would have.
 *
 * The one exception: at 64 kbps this encoder targets 24 kHz and its 44.1 -> 24
 * resampler produces a near-silent stream. Feeding it 22.05 kHz avoids that path
 * and yields a correct 64 kbps file. (Verified against reference LAME.)
 */
export function encoderInputRate(kbps: number, sourceRate: number): number {
  if (kbps === 64) return 22050;
  return sourceRate;
}

const MPEG_RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG-1
  2: [22050, 24000, 16000], // MPEG-2
  0: [11025, 12000, 8000],  // MPEG-2.5
};

const BITRATE_TABLE: Record<string, number[]> = {
  "3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

export interface Mp3Info {
  sampleRate: number;
  kbps: number;
  version: string;
}

/** Read what the encoder actually produced, rather than trusting what we asked for. */
export function parseMp3Header(bytes: Uint8Array): Mp3Info | null {
  const limit = Math.min(bytes.length - 4, 8192);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) continue;
    const verBits = (bytes[i + 1] >> 3) & 0x03;
    const layer = (bytes[i + 1] >> 1) & 0x03;
    if (verBits === 1 || layer !== 1) continue; // reserved version, or not Layer III
    const brIndex = (bytes[i + 2] >> 4) & 0x0f;
    const srIndex = (bytes[i + 2] >> 2) & 0x03;
    if (brIndex === 0 || brIndex === 15 || srIndex === 3) continue;
    const rates = MPEG_RATES[verBits];
    if (!rates) continue;
    const table = BITRATE_TABLE[verBits === 3 ? "3" : "2"];
    return {
      sampleRate: rates[srIndex],
      kbps: table[brIndex],
      version: verBits === 3 ? "MPEG-1" : verBits === 2 ? "MPEG-2" : "MPEG-2.5",
    };
  }
  return null;
}

export const BITRATES = [8, 16, 24, 32, 48, 64, 96, 128, 160, 192, 256, 320];

/* ------------------------------------------------------------------ *
 * Built-in test signals — the ones the paper puts in Figures 1-5.     *
 * ------------------------------------------------------------------ */

export type TestSignalId = "white" | "pink" | "brown" | "chords" | "transients";

export interface TestSignalDef {
  id: TestSignalId;
  label: string;
  blurb: string;
}

export const TEST_SIGNALS: TestSignalDef[] = [
  { id: "white", label: "White noise", blurb: "Figure 1 in the paper. Uniform energy everywhere — the worst case for a perceptual coder." },
  { id: "pink", label: "Pink noise", blurb: "−3 dB/octave. Closer to the spectral shape of real music." },
  { id: "brown", label: "Brown noise", blurb: "−6 dB/octave. Nearly all its energy is below 500 Hz." },
  { id: "chords", label: "Sine-tone chords", blurb: "Figure 3. Low-frequency sine tones survive 320 kbps well — but not entirely." },
  { id: "transients", label: "Transient clicks", blurb: "Sharp attacks in near-silence, the classic pre-echo trigger." },
];

/**
 * Two cascaded DC blockers at ~20 Hz. Raw pink and brown noise carry a lot of
 * sub-audio energy that no codec can represent; left in, it dominates the
 * difference and the "ghost" becomes rumble rather than anything the perceptual
 * model actually decided to discard.
 */
function highPass20(x: Float32Array, rate: number): Float32Array {
  const a = 1 - (2 * Math.PI * 20) / rate;
  for (let pass = 0; pass < 2; pass++) {
    let px = 0, py = 0;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      py = a * (py + xi - px);
      px = xi;
      x[i] = py;
    }
  }
  return x;
}

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

export function makeTestSignal(id: TestSignalId, seconds = 6, rate = ANALYSIS_RATE): Float32Array[] {
  const n = Math.floor(seconds * rate);
  const make = (seed: number) => {
    const x = new Float32Array(n);
    const rnd = seeded(seed);
    if (id === "white") {
      for (let i = 0; i < n; i++) x[i] = rnd() * 0.35;
    } else if (id === "pink") {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < n; i++) {
        const w = rnd();
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        x[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.05;
        b6 = w * 0.115926;
      }
    } else if (id === "brown") {
      let last = 0;
      for (let i = 0; i < n; i++) {
        last = (last + 0.02 * rnd()) / 1.02;
        x[i] = last * 3.2;
      }
    } else if (id === "chords") {
      const chords = [
        [110, 164.81, 220, 329.63],
        [130.81, 196, 261.63, 392],
        [146.83, 220, 293.66, 440],
        [98, 146.83, 196, 293.66],
      ];
      const per = n / chords.length;
      for (let ci = 0; ci < chords.length; ci++) {
        const start = Math.floor(ci * per);
        const end = Math.floor((ci + 1) * per);
        for (let i = start; i < end; i++) {
          const t = (i - start) / rate;
          const dur = (end - start) / rate;
          const env = Math.min(1, t * 12) * Math.min(1, (dur - t) * 6);
          let s = 0;
          for (let h = 0; h < chords[ci].length; h++) {
            s += Math.sin(2 * Math.PI * chords[ci][h] * (i / rate) + h * 0.7) / (h + 1.4);
          }
          x[i] = s * env * 0.28;
        }
      }
    } else {
      const spacing = Math.floor(rate * 0.35);
      for (let c = 0; c * spacing < n; c++) {
        const start = c * spacing + Math.floor(rate * 0.05);
        const decay = rate * 0.012;
        for (let i = 0; i < decay * 6 && start + i < n; i++) {
          x[start + i] += rnd() * Math.exp(-i / decay) * 0.7;
        }
      }
    }
    if (id === "white" || id === "pink" || id === "brown") {
      highPass20(x, rate);
      // Restore a sensible level after the high-pass.
      let peak = 0;
      for (let i = 0; i < n; i++) { const v = Math.abs(x[i]); if (v > peak) peak = v; }
      if (peak > 1e-9) {
        const g = 0.55 / peak;
        for (let i = 0; i < n; i++) x[i] *= g;
      }
    }
    return x;
  };
  return [make(0x1234567), make(0x89abcdef)];
}

/* ------------------------------------------------------------------ */

export function channelsToBuffer(ctx: BaseAudioContext, chans: Float32Array[], rate: number): AudioBuffer {
  const buf = ctx.createBuffer(chans.length, chans[0].length, rate);
  for (let c = 0; c < chans.length; c++) buf.copyToChannel(new Float32Array(chans[c]), c);
  return buf;
}

export function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} kB`;
  return `${(b / 1024 / 1024).toFixed(2)} MB`;
}

export function formatTime(s: number): string {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, "0")}`;
}
