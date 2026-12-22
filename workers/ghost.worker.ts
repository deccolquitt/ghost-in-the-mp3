/// <reference lib="webworker" />
import { Mp3Encoder } from "@breezystack/lamejs";
import {
  NOMINAL_DELAY, align, estimateDelay, gainMatch, ghostChannel, peakOf, rms,
} from "../lib/dsp";
import type { EncodeRequest, GhostRequest, WorkerRequest, WorkerResponse } from "../lib/messages";

function toInt16(x: Float32Array): Int16Array {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const s = Math.max(-1, Math.min(1, x[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function doEncode(req: EncodeRequest): WorkerResponse {
  const numCh = Math.min(2, req.channels.length);
  const enc = new Mp3Encoder(numCh, req.sampleRate, req.kbps);
  const left = toInt16(req.channels[0]);
  const right = numCh === 2 ? toInt16(req.channels[1]) : undefined;
  const block = 1152;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < left.length; i += block) {
    const l = left.subarray(i, i + block);
    const r = right ? right.subarray(i, i + block) : undefined;
    const chunk = numCh === 2 ? enc.encodeBuffer(l, r!) : enc.encodeBuffer(l);
    if (chunk.length > 0) { parts.push(new Uint8Array(chunk)); total += chunk.length; }
  }
  const tail = enc.flush();
  if (tail.length > 0) { parts.push(new Uint8Array(tail)); total += tail.length; }

  const mp3 = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { mp3.set(p, o); o += p.length; }
  return { id: req.id, job: "encode", mp3 };
}

function doGhost(req: GhostRequest): WorkerResponse {
  const { original, decoded, sampleRate, params } = req;
  const len = original[0].length;

  // When the encoder downsamples, its delay stretches by the same ratio once the
  // decoded audio is resampled back up, so scale both the search and the fallback.
  const scale = req.mp3Rate > 0 ? sampleRate / req.mp3Rate : 1;
  const delay = estimateDelay(
    original[0], decoded[0],
    -512, Math.ceil(3072 * scale), Math.round(NOMINAL_DELAY * scale),
  );
  const aligned = decoded.map((c) => align(c, delay.lag, len));
  const g = gainMatch(original[0], aligned[0]);
  for (const c of aligned) for (let i = 0; i < c.length; i++) c[i] *= g;

  const ghostRaw: Float32Array[] = [];
  let kept = 0, totalBins = 0;
  let specOriginal, specMp3, specGhost;

  for (let c = 0; c < original.length; c++) {
    const res = ghostChannel(original[c], aligned[c] ?? aligned[0], sampleRate, params, c === 0);
    ghostRaw.push(res.ghost);
    kept += res.binsKept;
    totalBins += res.binsTotal;
    if (c === 0) {
      specOriginal = res.specOriginal!;
      specMp3 = res.specMp3!;
      specGhost = res.specGhost!;
    }
  }

  const rawPeak = peakOf(ghostRaw);
  const normGain = rawPeak > 1e-9 ? 0.89 / rawPeak : 1;
  const ghost = ghostRaw.map((c) => {
    const out = new Float32Array(c.length);
    for (let i = 0; i < c.length; i++) out[i] = c[i] * normGain;
    return out;
  });

  const rO = rms(original[0]);
  const rM = rms(aligned[0]);
  const rG = rms(ghostRaw[0]);

  return {
    id: req.id,
    job: "ghost",
    ghost,
    ghostRaw,
    specOriginal: specOriginal!,
    specMp3: specMp3!,
    specGhost: specGhost!,
    stats: {
      delaySamples: delay.lag,
      delayConfidence: delay.confidence,
      delayFellBack: delay.fellBack,
      gain: g,
      keptPercent: totalBins ? (100 * kept) / totalBins : 0,
      rmsOriginal: rO,
      rmsMp3: rM,
      rmsGhost: rG,
      ghostBelowDb: rG > 0 && rO > 0 ? 20 * Math.log10(rG / rO) : -Infinity,
      normalisationDb: 20 * Math.log10(normGain),
    },
  };
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    if (req.job === "encode") {
      const res = doEncode(req) as Extract<WorkerResponse, { job: "encode" }>;
      (self as unknown as Worker).postMessage(res, [res.mp3.buffer]);
    } else {
      const res = doGhost(req) as Extract<WorkerResponse, { job: "ghost" }>;
      const transfer: ArrayBuffer[] = [
        ...res.ghost.map((c) => c.buffer as ArrayBuffer),
        ...res.ghostRaw.map((c) => c.buffer as ArrayBuffer),
        res.specOriginal.data.buffer as ArrayBuffer,
        res.specMp3.data.buffer as ArrayBuffer,
        res.specGhost.data.buffer as ArrayBuffer,
      ];
      (self as unknown as Worker).postMessage(res, transfer);
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id: req.id,
      job: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
