"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Spectrogram from "./Spectrogram";
import styles from "./GhostLab.module.css";
import type { GhostParams, SpecData } from "../lib/dsp";
import { encodeWav } from "../lib/dsp";
import type { GhostStats, WorkerRequest, WorkerRequestInit, WorkerResponse } from "../lib/messages";
import {
  ANALYSIS_RATE, BITRATES, TEST_SIGNALS, type Mp3Info, type TestSignalId,
  channelsToBuffer, decodeToRate, encoderInputRate, formatBytes, formatTime,
  makeTestSignal, parseMp3Header, resampleChannels,
} from "../lib/audio";

type Track = "original" | "mp3" | "ghost";

interface Source {
  key: string;
  name: string;
  blurb: string;
  channels: Float32Array[];
}

interface Result {
  mp3: Uint8Array;
  mp3Size: number;
  info: Mp3Info | null;
  ghost: Float32Array[];
  specOriginal: SpecData;
  specMp3: SpecData;
  specGhost: SpecData;
  stats: GhostStats;
}

const LENGTHS = [10, 30, 60, 0];
const FFT_SIZES = [512, 1024, 2048, 4096, 8192];
const OVERLAPS = [2, 4, 8];

const DEFAULT_PARAMS: GhostParams = {
  fftSize: 2048,
  overlap: 4,
  threshold: 0.08,
  floorDb: -110,
  mode: "resynth",
  phase: "original",
  diff: "removed",
};

function db(v: number) {
  return v > 0 ? `${(20 * Math.log10(v)).toFixed(1)} dB` : "−∞ dB";
}

export default function GhostLab() {
  const workerRef = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }>());
  const idRef = useRef(1);

  const [source, setSource] = useState<Source | null>(null);
  const [lengthSec, setLengthSec] = useState(30);
  const [kbps, setKbps] = useState(128);
  const [params, setParams] = useState<GhostParams>(DEFAULT_PARAMS);
  const [status, setStatus] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [playing, setPlaying] = useState<Track | null>(null);

  const cacheRef = useRef<{ key: string; mp3: Uint8Array; decoded: Float32Array[]; info: Mp3Info | null } | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const nodeRef = useRef<AudioBufferSourceNode | null>(null);
  const runningRef = useRef(false);

  /* ---------------- worker ---------------- */

  useEffect(() => {
    const w = new Worker(new URL("../workers/ghost.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = pending.current.get(e.data.id);
      if (!p) return;
      pending.current.delete(e.data.id);
      if (e.data.job === "error") p.reject(new Error(e.data.message));
      else p.resolve(e.data);
    };
    w.onerror = (e) => {
      for (const [, p] of pending.current) p.reject(new Error(e.message || "worker failed"));
      pending.current.clear();
    };
    workerRef.current = w;
    return () => { w.terminate(); workerRef.current = null; };
  }, []);

  const call = useCallback(<T extends WorkerResponse>(req: WorkerRequestInit): Promise<T> => {
    const w = workerRef.current;
    if (!w) return Promise.reject(new Error("worker not ready"));
    const id = idRef.current++;
    return new Promise<T>((resolve, reject) => {
      pending.current.set(id, { resolve: resolve as (r: WorkerResponse) => void, reject });
      w.postMessage({ ...req, id } as WorkerRequest);
    });
  }, []);

  /* ---------------- sources ---------------- */

  const loadTest = useCallback((id: TestSignalId) => {
    const def = TEST_SIGNALS.find((t) => t.id === id)!;
    setSource({ key: `test:${id}`, name: def.label, blurb: def.blurb, channels: makeTestSignal(id, 8) });
    cacheRef.current = null;
    setResult(null);
    setStatus("idle");
  }, []);

  useEffect(() => { loadTest("pink"); }, [loadTest]);

  const onFile = useCallback(async (file: File) => {
    setStatus("busy");
    setStep("decoding source file");
    setError("");
    try {
      const chans = await decodeToRate(await file.arrayBuffer(), ANALYSIS_RATE);
      setSource({
        key: `file:${file.name}:${file.size}`,
        name: file.name,
        blurb: "Your file, resampled to 44.1 kHz for analysis. Nothing leaves your browser.",
        channels: chans,
      });
      cacheRef.current = null;
      setResult(null);
      setStatus("idle");
      setStep("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not decode that file");
      setStatus("error");
    }
  }, []);

  /* ---------------- pipeline ---------------- */

  const trimmed = useMemo(() => {
    if (!source) return null;
    if (lengthSec === 0) return source.channels;
    const n = Math.min(source.channels[0].length, lengthSec * ANALYSIS_RATE);
    return source.channels.map((c) => c.subarray(0, n));
  }, [source, lengthSec]);

  const cacheKey = source ? `${source.key}|${lengthSec}|${kbps}` : "";

  const run = useCallback(async () => {
    if (!source || !trimmed || runningRef.current) return;
    runningRef.current = true;
    setStatus("busy");
    setError("");
    try {
      let cache = cacheRef.current;
      if (!cache || cache.key !== cacheKey) {
        const inputRate = encoderInputRate(kbps, ANALYSIS_RATE);
        setStep(`encoding MP3 · ${kbps} kbps`);
        const forEncode = await resampleChannels(
          trimmed.map((c) => c.slice()), ANALYSIS_RATE, inputRate,
        );
        const enc = await call<Extract<WorkerResponse, { job: "encode" }>>({
          job: "encode", channels: forEncode, sampleRate: inputRate, kbps,
        });
        setStep("decoding the MP3 back to PCM");
        const decoded = await decodeToRate(enc.mp3.slice().buffer, ANALYSIS_RATE);
        cache = { key: cacheKey, mp3: enc.mp3, decoded, info: parseMp3Header(enc.mp3) };
        cacheRef.current = cache;
      }

      setStep("aligning · STFT · differencing bins");
      const res = await call<Extract<WorkerResponse, { job: "ghost" }>>({
        job: "ghost",
        original: trimmed.map((c) => c.slice()),
        decoded: cache.decoded,
        sampleRate: ANALYSIS_RATE,
        mp3Rate: cache.info?.sampleRate ?? ANALYSIS_RATE,
        params,
      });

      setResult({
        mp3: cache.mp3,
        mp3Size: cache.mp3.length,
        info: cache.info,
        ghost: res.ghost,
        specOriginal: res.specOriginal,
        specMp3: res.specMp3,
        specGhost: res.specGhost,
        stats: res.stats,
      });
      setStatus("done");
      setStep("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    } finally {
      runningRef.current = false;
    }
  }, [source, trimmed, cacheKey, kbps, params, call]);

  // Changing only the analysis settings re-runs the cheap half automatically.
  const paramSig = JSON.stringify(params);
  useEffect(() => {
    if (!result || !cacheRef.current || cacheRef.current.key !== cacheKey) return;
    const t = setTimeout(() => { void run(); }, 260);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramSig]);

  /* ---------------- playback ---------------- */

  const stop = useCallback(() => {
    if (nodeRef.current) {
      nodeRef.current.onended = null;
      try { nodeRef.current.stop(); } catch { /* already stopped */ }
      nodeRef.current = null;
    }
    setPlaying(null);
  }, []);

  const play = useCallback((track: Track) => {
    if (!trimmed) return;
    if (playing === track) { stop(); return; }
    stop();
    audioRef.current ??= new AudioContext();
    const ctx = audioRef.current;
    void ctx.resume();

    let chans: Float32Array[] | null = null;
    if (track === "original") chans = trimmed.map((c) => c.slice());
    else if (track === "ghost") chans = result?.ghost ?? null;
    else if (result) chans = cacheRef.current?.decoded ?? null;
    if (!chans || !chans.length) return;

    const buf = channelsToBuffer(ctx, chans, ANALYSIS_RATE);
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(ctx.destination);
    node.onended = () => { nodeRef.current = null; setPlaying(null); };
    node.start();
    nodeRef.current = node;
    setPlaying(track);
  }, [trimmed, playing, result, stop]);

  useEffect(() => () => { nodeRef.current?.stop(); audioRef.current?.close(); }, []);
  useEffect(() => { stop(); }, [source, stop]);

  /* ---------------- downloads ---------------- */

  const download = useCallback((data: BlobPart, type: string, name: string) => {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, []);

  const baseName = (source?.name ?? "ghost").replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_");

  /* ---------------- derived ---------------- */

  const duration = trimmed ? trimmed[0].length / ANALYSIS_RATE : 0;
  const wavSize = trimmed ? trimmed[0].length * trimmed.length * 2 + 44 : 0;
  const busy = status === "busy";
  const needsEncode = !cacheRef.current || cacheRef.current.key !== cacheKey;

  return (
    <div className={styles.lab}>
      {/* ---------------- 1. source ---------------- */}
      <section className={styles.panel}>
        <header className={styles.panelHead}>
          <span className={styles.num}>01</span>
          <h2>Uncompressed source</h2>
        </header>

        <div className={styles.chips}>
          {TEST_SIGNALS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={source?.key === `test:${t.id}` ? `${styles.chip} ${styles.chipOn}` : styles.chip}
              onClick={() => loadTest(t.id)}
              disabled={busy}
            >
              {t.label}
            </button>
          ))}
          <label className={`${styles.chip} ${styles.upload}`}>
            Upload audio…
            <input
              type="file"
              accept="audio/*"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ""; }}
              disabled={busy}
            />
          </label>
        </div>

        {source ? <p className={styles.blurb}>{source.blurb}</p> : null}

        <div className={styles.row}>
          <label className={styles.field}>
            <span>Analyse</span>
            <select value={lengthSec} onChange={(e) => { setLengthSec(+e.target.value); setResult(null); cacheRef.current = null; }} disabled={busy}>
              {LENGTHS.map((l) => (
                <option key={l} value={l}>{l === 0 ? "whole file" : `first ${l} s`}</option>
              ))}
            </select>
          </label>
          <div className={styles.readout}>
            <span>{source ? `${source.channels.length === 2 ? "stereo" : "mono"} · 44.1 kHz · ${formatTime(duration)} · ${formatBytes(wavSize)} as WAV` : "—"}</span>
          </div>
        </div>
      </section>

      {/* ---------------- 2. codec ---------------- */}
      <section className={styles.panel}>
        <header className={styles.panelHead}>
          <span className={styles.num}>02</span>
          <h2>Encode to MP3</h2>
        </header>
        <p className={styles.blurb}>
          LAME runs in your browser. Low bitrates force a lower sample rate, exactly as the encoder does on
          disk — part of what makes the paper&rsquo;s 8 kbps noise sound so unlike the original.
        </p>

        <div className={styles.bitrates}>
          {BITRATES.map((b) => (
            <button
              key={b}
              type="button"
              className={b === kbps ? `${styles.rate} ${styles.rateOn}` : styles.rate}
              onClick={() => setKbps(b)}
              disabled={busy}
            >
              {b}
            </button>
          ))}
          <span className={styles.unit}>kbps</span>
        </div>

        <div className={styles.notes}>
          <span>
            {result?.info
              ? <>produced <b>{result.info.version} · {result.info.kbps} kbps · {(result.info.sampleRate / 1000).toString().replace(/0+$/, "").replace(/\.$/, "")} kHz</b></>
              : <>the encoder picks the MPEG version and output sample rate itself</>}
          </span>
          {kbps === 128 ? <span className={styles.tagline}>the paper&rsquo;s Tom&rsquo;s Diner setting</span> : null}
          {kbps === 320 ? <span className={styles.tagline}>the setting used for <i>moDernisT</i></span> : null}
          {kbps === 8 ? <span className={styles.tagline}>Figure 2 — noise at the floor</span> : null}
          {kbps === 64 ? <span className={styles.tagline}>&ldquo;low quality&rdquo; in the original listening tests</span> : null}
          {kbps === 96 ? <span className={styles.tagline}>&ldquo;high quality&rdquo; in the original listening tests</span> : null}
        </div>
      </section>

      {/* ---------------- 3. ghost hunting ---------------- */}
      <section className={styles.panel}>
        <header className={styles.panelHead}>
          <span className={styles.num}>03</span>
          <h2>Ghost hunting</h2>
        </header>
        <p className={styles.blurb}>
          Both files are transformed, compared bin by bin, and the difference is either resynthesised directly
          or used as a mask on the original. Everything below changes what the ghost sounds like.
        </p>

        <div className={styles.grid}>
          <label className={styles.field}>
            <span>Recovery</span>
            <select value={params.mode} onChange={(e) => setParams({ ...params, mode: e.target.value as GhostParams["mode"] })}>
              <option value="resynth">Resynthesise the difference</option>
              <option value="mask">Mask the original with the MP3</option>
            </select>
            <em>{params.mode === "resynth" ? "Inverse transform of what was subtracted — thinner, more spectral." : "Original bins kept only where the codec changed them — fuller, more recognisable."}</em>
          </label>

          <label className={styles.field}>
            <span>Phase</span>
            <select value={params.phase} onChange={(e) => setParams({ ...params, phase: e.target.value as GhostParams["phase"] })}>
              <option value="original">From the original</option>
              <option value="mp3">From the MP3</option>
              <option value="random">Discarded (random)</option>
            </select>
            <em>{params.phase === "random" ? "Throwing phase away smears everything into breath and whisper." : "Estimated phase keeps transients intact."}</em>
          </label>

          <label className={styles.field}>
            <span>Difference</span>
            <select value={params.diff} onChange={(e) => setParams({ ...params, diff: e.target.value as GhostParams["diff"] })}>
              <option value="removed">Removed energy only</option>
              <option value="absolute">Absolute (includes artefacts)</option>
            </select>
            <em>{params.diff === "removed" ? "Only bins the codec quietened — the deleted music." : "Also captures energy the codec added: pre-echo and quantisation noise."}</em>
          </label>

          <label className={styles.field}>
            <span>Window</span>
            <select value={params.fftSize} onChange={(e) => setParams({ ...params, fftSize: +e.target.value })}>
              {FFT_SIZES.map((n) => <option key={n} value={n}>{n} samples · {(1000 * n / ANALYSIS_RATE).toFixed(0)} ms</option>)}
            </select>
            <em>Short windows favour transients, long windows favour pitch.</em>
          </label>

          <label className={styles.field}>
            <span>Overlap</span>
            <select value={params.overlap} onChange={(e) => setParams({ ...params, overlap: +e.target.value })}>
              {OVERLAPS.map((n) => <option key={n} value={n}>{n}× · hop {params.fftSize / n}</option>)}
            </select>
            <em>More overlap, smoother resynthesis.</em>
          </label>

          <label className={styles.field}>
            <span>Masking threshold · {(params.threshold * 100).toFixed(0)}%</span>
            <input
              type="range" min={0} max={0.9} step={0.01} value={params.threshold}
              onChange={(e) => setParams({ ...params, threshold: +e.target.value })}
            />
            <em>A bin counts as lost only once this much of its energy is gone.</em>
          </label>

          <label className={styles.field}>
            <span>Noise floor · {params.floorDb} dB</span>
            <input
              type="range" min={-140} max={-40} step={1} value={params.floorDb}
              onChange={(e) => setParams({ ...params, floorDb: +e.target.value })}
            />
            <em>Ignore bins this far below the loudest one.</em>
          </label>

          <div className={styles.field}>
            <span>Presets</span>
            <div className={styles.presets}>
              <button type="button" onClick={() => setParams({ ...DEFAULT_PARAMS })}>Paper default</button>
              <button type="button" onClick={() => setParams({ ...params, mode: "resynth", phase: "random", fftSize: 4096, overlap: 8, threshold: 0.05 })}>Whisper</button>
              <button type="button" onClick={() => setParams({ ...params, mode: "mask", phase: "original", fftSize: 1024, overlap: 4, threshold: 0.35 })}>Pointillist</button>
              <button type="button" onClick={() => setParams({ ...params, mode: "resynth", phase: "original", fftSize: 512, overlap: 8, diff: "absolute", threshold: 0.02 })}>Pre-echo</button>
            </div>
          </div>
        </div>

        <div className={styles.runRow}>
          <button type="button" className={styles.run} onClick={() => void run()} disabled={busy || !source}>
            {busy ? "Working…" : needsEncode ? "Hunt the ghost" : "Re-analyse"}
          </button>
          <span className={styles.step}>{busy ? step : error ? <b className={styles.err}>{error}</b> : result ? "done" : "nothing recovered yet"}</span>
        </div>
        {busy ? <div className={styles.bar}><i /></div> : null}
      </section>

      {/* ---------------- 4. results ---------------- */}
      <section className={styles.panel}>
        <header className={styles.panelHead}>
          <span className={styles.num}>04</span>
          <h2>What was lost</h2>
        </header>

        <div className={styles.specs}>
          <Spectrogram
            spec={result?.specOriginal ?? null}
            label="Original — uncompressed"
            hint={result ? `RMS ${db(result.stats.rmsOriginal)}` : undefined}
            empty="run the pipeline"
          />
          <Spectrogram
            spec={result?.specMp3 ?? null}
            label={`MP3 — ${kbps} kbps, decoded`}
            hint={result ? `RMS ${db(result.stats.rmsMp3)} · ${formatBytes(result.mp3Size)} · ${(wavSize / result.mp3Size).toFixed(1)}× smaller` : undefined}
            empty="run the pipeline"
          />
          <Spectrogram
            spec={result?.specGhost ?? null}
            label="The ghost"
            hint={result ? `${result.stats.keptPercent.toFixed(1)}% of bins recovered` : undefined}
            empty="run the pipeline"
          />
        </div>

        <div className={styles.transport}>
          {(["original", "mp3", "ghost"] as Track[]).map((t) => (
            <button
              key={t}
              type="button"
              className={playing === t ? `${styles.play} ${styles.playOn}` : styles.play}
              onClick={() => play(t)}
              disabled={t !== "original" && !result}
            >
              {playing === t ? "■ stop" : "▶"} {t === "mp3" ? "MP3" : t}
            </button>
          ))}
          <div className={styles.spacer} />
          <button
            type="button"
            className={styles.dl}
            disabled={!result}
            onClick={() => result && download(new Uint8Array(result.mp3).slice(), "audio/mpeg", `${baseName}_${kbps}kbps.mp3`)}
          >
            ↓ mp3
          </button>
          <button
            type="button"
            className={styles.dl}
            disabled={!result}
            onClick={() => result && download(encodeWav(result.ghost, ANALYSIS_RATE), "audio/wav", `${baseName}_ghost_${kbps}kbps.wav`)}
          >
            ↓ ghost.wav
          </button>
        </div>

        {result?.info && result.info.kbps !== kbps ? (
          <p className={styles.emptyNote}>
            The encoder clamped this to <b>{result.info.kbps} kbps</b> at {result.info.sampleRate / 1000} kHz —
            {kbps} kbps is not available for the MPEG version it chose.
          </p>
        ) : null}

        {result && result.stats.keptPercent < 0.001 ? (
          <p className={styles.emptyNote}>
            Nothing crossed the threshold — at {kbps} kbps this source lost almost no energy the analysis can
            see. Lower the masking threshold, drop the noise floor, pick a lower bitrate, or switch
            <b> Difference</b> to <b>Absolute</b> to hear what the codec <i>added</i> instead of what it removed.
          </p>
        ) : null}

        {result ? (
          <dl className={styles.stats}>
            <div><dt>Ghost level</dt><dd>{result.stats.ghostBelowDb.toFixed(1)} dB below source</dd></div>
            <div><dt>Playback gain</dt><dd>{result.stats.normalisationDb > 0 ? "+" : ""}{result.stats.normalisationDb.toFixed(1)} dB applied</dd></div>
            <div><dt>Bins recovered</dt><dd>{result.stats.keptPercent.toFixed(2)}%</dd></div>
            <div>
              <dt>Codec delay removed</dt>
              <dd>
                {result.stats.delaySamples} samples
                {result.stats.delayFellBack
                  ? <span className={styles.flag}> · assumed</span>
                  : <span className={styles.dim}> · r={result.stats.delayConfidence.toFixed(2)}</span>}
              </dd>
            </div>
            <div><dt>Level match</dt><dd>×{result.stats.gain.toFixed(4)}</dd></div>
            <div>
              <dt>Encoded as</dt>
              <dd>
                {result.info
                  ? `${result.info.version} · ${result.info.kbps} kbps · ${(result.info.sampleRate / 1000).toString().replace(/0+$/, "").replace(/\.$/, "")} kHz`
                  : "unknown"}
              </dd>
            </div>
          </dl>
        ) : null}

        <p className={styles.footnote}>
          Each spectrogram is normalised to its own peak, and the ghost is normalised for playback — it is
          genuinely {result ? `${Math.abs(result.stats.ghostBelowDb).toFixed(0)} dB` : "tens of dB"} quieter than
          the audio it came from. That is the point: these are sounds the codec decided you could not hear.
        </p>
      </section>
    </div>
  );
}
