"use client";

import { useEffect, useRef } from "react";
import type { SpecData } from "../lib/dsp";

// Quiet is the page grey, loud is black.
const STOPS: [number, number, number, number][] = [
  [0.0, 212, 212, 212],
  [0.6, 165, 165, 165],
  [0.82, 100, 100, 100],
  [1.0, 0, 0, 0],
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
    ctx.font = "10px Helvetica, Arial, sans-serif";
    ctx.textBaseline = "middle";
    const logMin = Math.log(spec.fMin);
    const logMax = Math.log(spec.fMax);
    for (const f of [100, 1000, 10000]) {
      if (f <= spec.fMin || f >= spec.fMax) continue;
      const y = cssH - ((Math.log(f) - logMin) / (logMax - logMin)) * cssH;
      ctx.strokeStyle = "rgba(0,0,0,0.2)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(cssW, y + 0.5);
      ctx.stroke();
      // Plain plate behind the label, so it reads over loud parts too.
      const text = hzLabel(f);
      ctx.fillStyle = "#d4d4d4";
      ctx.fillRect(0, y - 15, ctx.measureText(text).width + 8, 15);
      ctx.fillStyle = "#000";
      ctx.fillText(text, 4, y - 7);
    }
  }, [spec]);

  return (
    <figure className="spectrum">
      <figcaption>
        <span>{label}</span>
        {hint ? <span className="muted">{hint}</span> : null}
      </figcaption>
      <div className="box">
        <canvas ref={canvasRef} />
        {!spec ? <div className="empty">{empty ?? "—"}</div> : null}
      </div>
    </figure>
  );
}
