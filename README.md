# Ghost in the MP3

Hear what MP3 compression throws away. The app encodes your audio to MP3 in
the browser, then plays the difference between the original and the result.
Nothing is uploaded.

Based on *The Ghost in the MP3* by Ryan Maguire: https://theghostinthemp3.com

## Running it

```sh
npm install
npm run dev      # http://localhost:3000
npm run build    # static site in out/
```

Pushing to `main` publishes it to GitHub Pages (`.github/workflows/pages.yml`).

## Example clip

`public/example/` holds a five-second excerpt of "Tom's Diner" by Suzanne Vega,
with the MP3 (128 kbps) and ghost this app made from it. It is there to
demonstrate the effect, belongs to its owners, and is not covered by any licence
in this repo.
