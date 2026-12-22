"use client";

import { useEffect, useRef } from "react";
import type { SpecData } from "../lib/dsp";
import styles from "./Spectrogram.module.css";

// A magma-ish ramp: black -> deep violet -> magenta -> amber -> white.
const STOPS: [number, number, number, number][] = [
  [0.0, 6, 4, 14],
  [0.15, 33, 14, 62],
  [0.3, 84, 22, 96],
  [0.45, 140, 30, 96],
  [0.6, 196, 52, 76],
  [0.75, 238, 104, 55],
  [0.88, 250, 172, 74],
  [1.0, 252, 245, 205],
];

function ramp(v: number, out: Uint8ClampedArray, o: number) {
  let i = 0;
  while (i < STOPS.length - 2 && v > STOPS[i + 1][0]) i++;
  const [p0, r0, g0, b0] = STOPS[i];
  const [p1, r1, g1, b1] = STOPS[i + 1];
  const t = p1 === p0 ? 0 : (v - p0) / (p1 - p0);
  out[o] = r0 + (r1 - r0) * t;
  out[o + 1] = g0 + (g1 - g0) * t;
  out[o + 2] = b0 + (b1 - b0) * t;
  out[o + 3] = 255;
}

function hzLabel(f: number) {
  return f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${Math.round(f)}`;
}

export default function Spectrogram({
  spec,
  label,
  hint,
  empty,
}: {
  spec: SpecData | null;
  label: string;
  hint?: string;
  empty?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !spec) return;
    const { cols, rows, data } = spec;

    const off = document.createElement("canvas");
    off.width = cols;
    off.height = rows;
    const octx = off.getContext("2d");
    if (!octx) return;
    const img = octx.createImageData(cols, rows);
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < rows; y++) {
        // Row 0 is the lowest frequency; canvas y grows downward.
        ramp(data[x * rows + y], img.data, ((rows - 1 - y) * cols + x) * 4);
      }
    }
    octx.putImageData(img, 0, 0);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = canvas.clientWidth || 600;
    const cssH = canvas.clientHeight || 180;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(off, 0, 0, cssW, cssH);

    // Frequency gridlines.
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    const logMin = Math.log(spec.fMin);
    const logMax = Math.log(spec.fMax);
    for (const f of [100, 1000, 10000]) {
      if (f <= spec.fMin || f >= spec.fMax) continue;
      const y = cssH - ((Math.log(f) - logMin) / (logMax - logMin)) * cssH;
      ctx.strokeStyle = "rgba(255,255,255,0.13)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(cssW, y + 0.5);
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.fillText(`${hzLabel(f)}`, 4, y - 7);
    }
  }, [spec]);

  return (
    <figure className={styles.wrap}>
      <figcaption className={styles.caption}>
        <span className={styles.label}>{label}</span>
        {hint ? <span className={styles.hint}>{hint}</span> : null}
      </figcaption>
      <div className={styles.canvasBox}>
        <canvas ref={canvasRef} className={styles.canvas} />
        {!spec ? <div className={styles.empty}>{empty ?? "—"}</div> : null}
      </div>
    </figure>
  );
}
