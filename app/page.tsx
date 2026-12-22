import GhostLab from "../components/GhostLab";
import styles from "./page.module.css";

const PAPER = "https://www.theghostinthemp3.com/media_files/pdf/TheGhostICMC.pdf";
const SITE = "https://theghostinthemp3.com";

export default function Home() {
  return (
    <main className={styles.main}>
      <header className={styles.hero}>
        <p className={styles.kicker}>ICMC | SMC 2014 · Athens · after Ryan Maguire</p>
        <h1 className={styles.title}>
          The Ghost<span className={styles.thin}> in the </span>MP3
        </h1>
        <p className={styles.lede}>
          A working implementation of the paper&rsquo;s <b>ghost hunting</b> method. Audio is encoded to MP3 and
          decoded again entirely in your browser, both versions are transformed to the frequency domain, and the
          bins are compared one by one. What differs is what the codec decided you would never miss. That
          residue is resynthesised, and you can listen to it.
        </p>
        <p className={styles.links}>
          <a href={PAPER} target="_blank" rel="noreferrer">Read the paper (PDF)</a>
          <span className={styles.dot}>·</span>
          <a href={SITE} target="_blank" rel="noreferrer">theghostinthemp3.com</a>
          <span className={styles.dot}>·</span>
          <span className={styles.local}>nothing is uploaded — all DSP runs locally</span>
        </p>
      </header>

      <blockquote className={styles.quote}>
        &ldquo;Where the two files are the same or similar, the information in the original audio has been largely
        preserved in the MP3. However, corresponding time-frequency bins which differ significantly between the two
        files betray spots where information has been altered or deleted.&rdquo;
        <cite>§2, Ghost Hunting</cite>
      </blockquote>

      <GhostLab />

      <section className={styles.notes}>
        <h2>How this maps onto the paper</h2>
        <div className={styles.cols}>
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
        <p className={styles.credit}>
          Paper and method: Ryan Maguire, Virginia Center for Computer Music,{" "}
          <i>The Ghost in the MP3</i>, Proceedings ICMC|SMC 2014, pp. 243–247. CC BY 3.0. This is an
          independent implementation for listening and study, not affiliated with the author.
        </p>
      </section>
    </main>
  );
}
