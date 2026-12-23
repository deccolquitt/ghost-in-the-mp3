import Example from "../components/Example";
import GhostLab from "../components/GhostLab";
import Y7Logo from "../components/Y7Logo";

const PAPER = "https://www.theghostinthemp3.com/media_files/pdf/TheGhostICMC.pdf";
const SITE = "https://theghostinthemp3.com";

export default function Home() {
  return (
    <main className="page">
      <header className="top">
        <Y7Logo />
        <h1>Ghost in the MP3</h1>
        <p className="lede">Hear what MP3 compression throws away.</p>
      </header>

      <Example />
      <GhostLab />

      <section className="panel">
        <h2>About</h2>
        <p>
          Based on <i>The Ghost in the MP3</i> by Ryan Maguire.{" "}
          <a href={PAPER} target="_blank" rel="noreferrer">Read the paper</a> or visit{" "}
          <a href={SITE} target="_blank" rel="noreferrer">theghostinthemp3.com</a>.
        </p>
        <details>
        <summary>How this compares with the paper</summary>
        <div className="cols">
          <div>
            <h3>What is faithful</h3>
            <ul>
              <li>WAV → MP3 → WAV round trip through LAME, at the bitrate you choose.</li>
              <li>Frequency-domain comparison, not time-domain phase inversion — §2 reports that the time-domain
                  approach fails because of quantisation and phase estimation differences.</li>
              <li>Both routes forward: resynthesising the difference matrix, and zeroing the original&rsquo;s bins
                  where the difference is near-null so the MP3 acts as a mask.</li>
              <li>The variables the paper names as compositionally significant: bitrate, window and hop size,
                  masking threshold, and whether phase is estimated or discarded.</li>
            </ul>
          </div>
          <div>
            <h3>What differs</h3>
            <ul>
              <li>The original ran in Python on Bregman, pyo and pydub. This is TypeScript in a Web Worker, using
                  its own STFT — the constant-Q option is not implemented here.</li>
              <li>The codec delay is removed by cross-correlation and the MP3&rsquo;s level is least-squares matched
                  before differencing, so alignment error does not masquerade as a ghost.</li>
              <li>The ghost is peak-normalised for playback. The gain applied is shown, because how far it had to be
                  lifted is itself the finding.</li>
              <li>No <i>moDernisT</i> here: the built-in sources are the paper&rsquo;s noise and sine-tone figures,
                  plus whatever you bring.</li>
            </ul>
          </div>
        </div>
        </details>
        <p className="muted">
          Paper and method: Ryan Maguire, Virginia Center for Computer Music,{" "}
          <i>The Ghost in the MP3</i>, Proceedings ICMC|SMC 2014, pp. 243–247. CC BY 3.0. This is an
          independent implementation for listening and study, not affiliated with the author.
        </p>
      </section>

      <p className="foot">Runs in your browser. Nothing is uploaded.</p>
    </main>
  );
}
