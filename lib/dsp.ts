import { FFT, nextPow2 } from "./fft";

export type GhostMode = "resynth" | "mask";
export type PhaseSource = "original" | "mp3" | "random";
export type DiffMode = "removed" | "absolute";

export interface GhostParams {
  /** STFT window size in samples (power of two). */
  fftSize: number;
  /** Overlap factor: hop = fftSize / overlap. */
  overlap: number;
  /** Masking threshold: fraction of a bin's original magnitude that must be missing. */
  threshold: number;
  /** Absolute floor, dB relative to the loudest bin, below which bins are ignored. */
  floorDb: number;
  /** resynth = inverse-transform the difference; mask = use the MP3 as a mask on the original. */
  mode: GhostMode;
  phase: PhaseSource;
  /** removed = positive part only; absolute = |difference|, so MP3 artefacts come through too. */
  diff: DiffMode;
}

export interface SpecData {
  cols: number;
  rows: number;
  /** Normalised 0..1 magnitudes, column-major: data[col * rows + row]. Row 0 = low frequency. */
  data: Float32Array;
  fMin: number;
  fMax: number;
  duration: number;
}

const SPEC_COLS = 700;
const SPEC_ROWS = 220;

export function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/* ------------------------------------------------------------------ *
 * Alignment: the decoder hands back the MP3 with a codec delay in     *
 * front of it. Without removing that, every bin "differs" and the     *
 * ghost is just the whole song. FFT cross-correlation finds the lag.  *
 * ------------------------------------------------------------------ */

/**
 * Nominal LAME encoder delay in *output* samples. When the encoder downsamples,
 * the delay measured in source samples scales by the same ratio, which is why
 * the search range and fallback below are both scaled by the caller.
 */
export const NOMINAL_DELAY = 1105;

export interface DelayEstimate {
  lag: number;
  /** Normalised correlation at the chosen lag, 0..1. */
  confidence: number;
  fellBack: boolean;
}

/**
 * Normalised cross-correlation over the plausible codec-delay range only.
 * A plain unnormalised argmax over a wide range goes badly wrong on signals
 * with little high-frequency content (brown noise), where the correlation
 * peak is broad and the codec has altered the signal heavily.
 */
export function estimateDelay(
  a: Float32Array,
  b: Float32Array,
  minLag = -512,
  maxLag = 3072,
  nominal = NOMINAL_DELAY,
): DelayEstimate {
  const usable = Math.min(a.length, b.length);
  const fallback: DelayEstimate = { lag: nominal, confidence: 0, fellBack: true };
  if (usable < 8192) return fallback;

  // Start where there is actually signal, so silence at the head does not dominate.
  let start = 0;
  const step = 1024;
  for (let i = 0; i + step < usable; i += step) {
    let e = 0;
    for (let j = i; j < i + step; j++) e += a[j] * a[j];
    if (e / step > 1e-7) { start = i; break; }
  }

  const L = Math.min(1 << 17, usable - start - maxLag - 1);
  if (L < 8192) return fallback;
  const n = nextPow2(2 * L);
  const fft = new FFT(n);

  const are = new Float64Array(n), aim = new Float64Array(n);
  const bre = new Float64Array(n), bim = new Float64Array(n);
  for (let i = 0; i < L; i++) are[i] = a[start + i];
  for (let i = 0; i < Math.min(n, usable - start); i++) bre[i] = b[start + i];
  fft.forward(are, aim);
  fft.forward(bre, bim);

  // conj(A) * B
  const cre = new Float64Array(n), cim = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    cre[i] = are[i] * bre[i] + aim[i] * bim[i];
    cim[i] = are[i] * bim[i] - aim[i] * bre[i];
  }
  fft.inverse(cre, cim);

  // Energy of a's segment, and a sliding energy for b so the score is normalised.
  let ea = 0;
  for (let i = 0; i < L; i++) ea += a[start + i] * a[start + i];
  if (ea < 1e-12) return fallback;

  const lo = Math.max(minLag, -start);
  const hi = Math.min(maxLag, usable - start - L - 1);
  if (hi <= lo) return fallback;

  let eb = 0;
  for (let i = 0; i < L; i++) { const v = b[start + lo + i]; eb += v * v; }

  let bestLag = nominal, best = -Infinity;
  for (let lag = lo; lag <= hi; lag++) {
    if (lag > lo) {
      const out = b[start + lag - 1];
      const inc = b[start + lag + L - 1];
      eb += inc * inc - out * out;
    }
    if (eb > 1e-12) {
      const idx = lag >= 0 ? lag : n + lag;
      const r = cre[idx] / Math.sqrt(ea * eb);
      if (r > best) { best = r; bestLag = lag; }
    }
  }

  if (!(best > 0.2)) return { lag: nominal, confidence: Math.max(0, best), fellBack: true };
  return { lag: bestLag, confidence: best, fellBack: false };
}

/** Shift `b` left by `lag` samples and trim/pad it to `length`. */
export function align(b: Float32Array, lag: number, length: number): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const j = i + lag;
    out[i] = j >= 0 && j < b.length ? b[j] : 0;
  }
  return out;
}

/**
 * Least-squares scalar gain that best matches `b` to `a`, to absorb the codec's
 * small level drift. Clamped hard: real drift is a fraction of a dB, so a large
 * fit means the codec changed the signal itself and correcting for it would only
 * manufacture a ghost.
 */
export function gainMatch(a: Float32Array, b: Float32Array): number {
  let num = 0, den = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { num += a[i] * b[i]; den += b[i] * b[i]; }
  if (den < 1e-12) return 1;
  const g = num / den;
  return g > 0.9 && g < 1.12 ? g : 1;
}

/* ------------------------------------------------------------------ *
 * The ghost itself.                                                   *
 * ------------------------------------------------------------------ */

export interface ChannelResult {
  ghost: Float32Array;
  binsKept: number;
  binsTotal: number;
}

/**
 * Accumulates a log-frequency spectrogram. Rows sample the bins directly
 * (max within the row's band, interpolated where the band is narrower than
 * one bin) so the sparse low end does not come out striped.
 */
class SpecAccum {
  readonly data: Float32Array;
  constructor(
    readonly cols: number,
    readonly rows: number,
    private readonly binLo: Float64Array,
    private readonly binHi: Float64Array,
    private readonly nBins: number,
  ) {
    this.data = new Float32Array(cols * rows);
  }

  add(col: number, mags: Float64Array) {
    if (col < 0 || col >= this.cols) return;
    const base = col * this.rows;
    const last = this.nBins - 1;
    for (let r = 0; r < this.rows; r++) {
      const b0 = this.binLo[r];
      const b1 = this.binHi[r];
      const i0 = Math.max(0, Math.ceil(b0));
      const i1 = Math.min(last, Math.floor(b1));
      let v: number;
      if (i1 >= i0) {
        v = 0;
        for (let i = i0; i <= i1; i++) if (mags[i] > v) v = mags[i];
      } else {
        const bc = Math.min(last, Math.max(0, (b0 + b1) / 2));
        const i = Math.min(last - 1, Math.floor(bc));
        const t = bc - i;
        v = mags[i] * (1 - t) + mags[i + 1] * t;
      }
      if (v > this.data[base + r]) this.data[base + r] = v;
    }
  }
}

interface RowBins {
  lo: Float64Array;
  hi: Float64Array;
  fMin: number;
  fMax: number;
}

function buildRowBins(sampleRate: number, fftSize: number, rows: number): RowBins {
  const fMin = Math.max(20, (2 * sampleRate) / fftSize);
  const fMax = sampleRate / 2;
  const logMin = Math.log(fMin);
  const logMax = Math.log(fMax);
  const lo = new Float64Array(rows);
  const hi = new Float64Array(rows);
  const freqAt = (r: number) => Math.exp(logMin + ((logMax - logMin) * r) / (rows - 1));
  for (let r = 0; r < rows; r++) {
    lo[r] = (freqAt(r - 0.5) * fftSize) / sampleRate;
    hi[r] = (freqAt(r + 0.5) * fftSize) / sampleRate;
  }
  return { lo, hi, fMin, fMax };
}

function finishSpec(
  accum: Float32Array, cols: number, rows: number, fMin: number, fMax: number,
  duration: number, floorDb: number,
): SpecData {
  let peak = 0;
  for (let i = 0; i < accum.length; i++) if (accum[i] > peak) peak = accum[i];
  const out = new Float32Array(accum.length);
  if (peak > 0) {
    const ref = peak;
    for (let i = 0; i < accum.length; i++) {
      const db = 20 * Math.log10(Math.max(accum[i], 1e-12) / ref);
      out[i] = Math.max(0, Math.min(1, (db - floorDb) / -floorDb));
    }
  }
  return { cols, rows, data: out, fMin, fMax, duration };
}

export interface GhostChannelOutput {
  ghost: Float32Array;
  binsKept: number;
  binsTotal: number;
  specOriginal?: SpecData;
  specMp3?: SpecData;
  specGhost?: SpecData;
}

/**
 * Core of the paper: STFT both signals, compare bin by bin, and either
 * resynthesise the difference or use it as a mask on the original.
 */
export function ghostChannel(
  orig: Float32Array,
  mp3: Float32Array,
  sampleRate: number,
  p: GhostParams,
  collectSpectrograms: boolean,
): GhostChannelOutput {
  const N = p.fftSize;
  const hop = Math.max(1, Math.floor(N / p.overlap));
  const nBins = N / 2 + 1;
  const len = orig.length;
  const fft = new FFT(N);
  const win = hann(N);

  // Pad by a full window at each end so every output sample sees a complete
  // overlap-add. Without this the first and last frames divide by a near-zero
  // window sum and the ghost opens with a crack.
  const pad = N;
  const padded = len + 2 * pad;
  const frames = Math.max(1, Math.ceil(padded / hop));
  const outLen = (frames - 1) * hop + N;
  const acc = new Float64Array(outLen);
  const wsum = new Float64Array(outLen);

  const aRe = new Float64Array(N), aIm = new Float64Array(N);
  const bRe = new Float64Array(N), bIm = new Float64Array(N);
  const oRe = new Float64Array(N), oIm = new Float64Array(N);
  const magO = new Float64Array(nBins), magM = new Float64Array(nBins);
  const magG = new Float64Array(nBins);

  // Absolute floor, referenced to the loudest bin of the original.
  let peakBin = 0;
  {
    const pr = new Float64Array(N), pi = new Float64Array(N);
    const probe = Math.max(1, Math.floor(frames / 64));
    for (let f = 0; f < frames; f += probe) {
      const off = f * hop;
      for (let i = 0; i < N; i++) {
        const si = off + i - pad;
        pr[i] = (si >= 0 && si < len ? orig[si] : 0) * win[i];
        pi[i] = 0;
      }
      fft.forward(pr, pi);
      for (let k = 0; k < nBins; k++) {
        const m = Math.hypot(pr[k], pi[k]);
        if (m > peakBin) peakBin = m;
      }
    }
  }
  const floorLin = peakBin * Math.pow(10, p.floorDb / 20);

  let specO: SpecAccum | null = null, specM: SpecAccum | null = null, specG: SpecAccum | null = null;
  // Never ask for more columns than there are frames, or some columns stay empty
  // and the spectrogram picks up black seams.
  const specCols = Math.min(SPEC_COLS, frames);
  let rowBins: RowBins = { lo: new Float64Array(0), hi: new Float64Array(0), fMin: 20, fMax: sampleRate / 2 };
  if (collectSpectrograms) {
    rowBins = buildRowBins(sampleRate, N, SPEC_ROWS);
    specO = new SpecAccum(specCols, SPEC_ROWS, rowBins.lo, rowBins.hi, nBins);
    specM = new SpecAccum(specCols, SPEC_ROWS, rowBins.lo, rowBins.hi, nBins);
    specG = new SpecAccum(specCols, SPEC_ROWS, rowBins.lo, rowBins.hi, nBins);
  }

  let binsKept = 0;
  const binsTotal = frames * nBins;
  let rngState = 0x9e3779b9;
  const rnd = () => {
    rngState ^= rngState << 13; rngState ^= rngState >>> 17; rngState ^= rngState << 5;
    return (rngState >>> 0) / 4294967296;
  };

  for (let f = 0; f < frames; f++) {
    const off = f * hop;
    for (let i = 0; i < N; i++) {
      const si = off + i - pad;
      const s = si >= 0 && si < len ? orig[si] : 0;
      const m = si >= 0 && si < mp3.length ? mp3[si] : 0;
      aRe[i] = s * win[i]; aIm[i] = 0;
      bRe[i] = m * win[i]; bIm[i] = 0;
    }
    fft.forward(aRe, aIm);
    fft.forward(bRe, bIm);

    for (let k = 0; k < nBins; k++) {
      magO[k] = Math.hypot(aRe[k], aIm[k]);
      magM[k] = Math.hypot(bRe[k], bIm[k]);
    }

    oRe.fill(0); oIm.fill(0);

    for (let k = 0; k < nBins; k++) {
      const d = magO[k] - magM[k];
      const dv = p.diff === "removed" ? Math.max(0, d) : Math.abs(d);
      magG[k] = 0;

      const keep = dv > p.threshold * magO[k] + floorLin;
      if (!keep) continue;
      binsKept++;

      const mag = p.mode === "resynth" ? dv : magO[k];
      if (mag <= 0) continue;
      magG[k] = mag;

      let re: number, im: number;
      if (p.phase === "random") {
        const th = rnd() * 2 * Math.PI;
        re = mag * Math.cos(th); im = mag * Math.sin(th);
      } else if (p.phase === "mp3" && magM[k] > 1e-12) {
        const s = mag / magM[k];
        re = bRe[k] * s; im = bIm[k] * s;
      } else if (magO[k] > 1e-12) {
        const s = mag / magO[k];
        re = aRe[k] * s; im = aIm[k] * s;
      } else {
        continue;
      }

      oRe[k] = re; oIm[k] = im;
      if (k > 0 && k < N / 2) { oRe[N - k] = re; oIm[N - k] = -im; }
    }
    oIm[0] = 0;
    if (N / 2 < N) oIm[N / 2] = 0;

    if (specO) {
      const col = Math.min(specCols - 1, Math.floor((f * specCols) / frames));
      specO.add(col, magO);
      specM!.add(col, magM);
      specG!.add(col, magG);
    }

    fft.inverse(oRe, oIm);
    for (let i = 0; i < N; i++) {
      acc[off + i] += oRe[i] * win[i];
      wsum[off + i] += win[i] * win[i];
    }
  }

  // Steady-state window sum, used as a relative guard: anything far below it is
  // an edge frame and gets muted rather than amplified.
  let wmax = 0;
  for (let i = 0; i < outLen; i++) if (wsum[i] > wmax) wmax = wsum[i];
  const wmin = wmax * 0.25;

  const ghost = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const w = wsum[i + pad];
    ghost[i] = w > wmin ? acc[i + pad] / w : 0;
  }

  const duration = len / sampleRate;
  return {
    ghost,
    binsKept,
    binsTotal,
    specOriginal: specO ? finishSpec(specO.data, specCols, SPEC_ROWS, rowBins.fMin, rowBins.fMax, duration, -96) : undefined,
    specMp3: specM ? finishSpec(specM.data, specCols, SPEC_ROWS, rowBins.fMin, rowBins.fMax, duration, -96) : undefined,
    specGhost: specG ? finishSpec(specG.data, specCols, SPEC_ROWS, rowBins.fMin, rowBins.fMax, duration, -96) : undefined,
  };
}

/* ------------------------------------------------------------------ */

export function rms(x: Float32Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}

export function peakOf(chans: Float32Array[]): number {
  let p = 0;
  for (const c of chans) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > p) p = v; }
  return p;
}

export function encodeWav(chans: Float32Array[], sampleRate: number): ArrayBuffer {
  const numCh = chans.length;
  const len = chans[0].length;
  const bytes = 44 + len * numCh * 2;
  const buf = new ArrayBuffer(bytes);
  const view = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); view.setUint32(4, bytes - 8, true); str(8, "WAVE");
  str(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numCh * 2, true); view.setUint16(32, numCh * 2, true);
  view.setUint16(34, 16, true); str(36, "data"); view.setUint32(40, len * numCh * 2, true);
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return buf;
}
