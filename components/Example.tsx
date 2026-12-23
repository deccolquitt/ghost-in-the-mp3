"use client";

import { useEffect, useRef, useState } from "react";

const DIR = `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/example`;
const TRACKS = [
  { id: "original", label: "Original", file: "original.flac" },
  { id: "mp3", label: "MP3", file: "mp3.mp3" },
  { id: "ghost", label: "Ghost", file: "ghost.flac" },
];

/** Sent whenever something starts playing, so only one player sounds at once. */
export const PLAY_EVENT = "ghost:play";

export default function Example() {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);

  useEffect(() => {
    const stop = (e: Event) => {
      if ((e as CustomEvent).detail === "example") return;
      audioRef.current?.pause();
      setPlaying(null);
    };
    window.addEventListener(PLAY_EVENT, stop);
    return () => window.removeEventListener(PLAY_EVENT, stop);
  }, []);

  function toggle(id: string, file: string) {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing === id) {
      audio.pause();
      setPlaying(null);
      return;
    }
    window.dispatchEvent(new CustomEvent(PLAY_EVENT, { detail: "example" }));
    audio.src = `${DIR}/${file}`;
    setPlaying(id);
    // A quick second click interrupts the first; only a real failure resets.
    audio.play().catch((e) => { if (e.name !== "AbortError") setPlaying(null); });
  }

  return (
    <section className="panel">
      <h2>Example</h2>
      <div className="trio">
        {TRACKS.map((t) => (
          <div key={t.id}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`${DIR}/${t.id}.png`} width={640} height={400} alt={`Spectrogram: ${t.label}`} />
            <button type="button" className={playing === t.id ? "btn on" : "btn"} onClick={() => toggle(t.id, t.file)}>
              {playing === t.id ? "■" : "▶"} {t.label}
            </button>
          </div>
        ))}
      </div>
      <audio ref={audioRef} preload="none" onEnded={() => setPlaying(null)} />
      <p className="example-note">
        <i>Tom&rsquo;s Diner</i>, Suzanne Vega. 128 kbps. The ghost is turned up so you can hear it.
      </p>
    </section>
  );
}
