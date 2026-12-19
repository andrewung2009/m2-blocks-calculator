# M2 Blocks Calculator

**Live:** <https://andrewung2009.github.io/m2-blocks-calculator/>

An offline calculator for **M2 Blocks** — the 2048-style merge game where numbered
blocks are dropped into columns and two equal tiles fuse into the next power of two.

Type a value the way the game prints it (`24a`, `62w`, `1x`, `999Q`) and the tool tells
you the exact integer, which power of two it is, the nearest real tiles, and what it
costs to build. It also analyses a whole board, simulates drops, and can read your
board straight from a screenshot with local OCR.

Everything runs on your machine. No accounts, no network calls, no uploads.

---

## Quick start

**Requirements:** Node.js 18+ (only for the local HTTP server that the OCR needs).

1. Double-click **`start.bat`**.
2. The app opens at <http://localhost:8099/>.

`start.bat` runs `node serve.js`, which serves this folder and opens the browser.
Close the console window (or press `Ctrl+C`) to stop it.

> The screenshot reader needs `http://` rather than `file://` because browsers block
> workers and WASM on local files. The rest of the app works if you open
> `index.html` directly, but OCR will be disabled.

---

## What it does

| Tab | Input | Output |
|---|---|---|
| **Value → 2^x** | `62w`, `24a`, `1x` | exact integer, 2^x, nearest tiles, build cost |
| **Target → cost** | `1a`, `2^291` | first tile at/above the target, blocks, merges, score |
| **Board** | `62w 15w \| 1x \| 3w \| 994w 62w 1w \| 31w 7w` | totals, merges, progress, per-column detail |
| **Screenshot** | a phone screenshot | grid detection, OCR, editable board, send to Board |
| **Ladder** | arrows, slider, jump (`aa`, `zz`, `aaa`) | step from 2 to `zz` with before/current/after tiles, plus the paged table |
| **Reference** | — | formulas and the suffix rules beyond `z` |

### Value → 2^x

`24a` = 24 × 10¹⁸ ≈ 2^64.38, between the 2^64 tile (18a) and the 2^65 tile (36a).
`62w` = 62 × 10⁸⁴, which is the 2^285 tile. The game truncates the printed mantissa,
so the tool snaps each printed value to the unique power of two inside its window.

### Board analysis

Paste columns separated by `|` (or one per line), **top → bottom**. The board tab
shows total value, highest tile, progress to the next tile, immediate merges
(equal neighbours you can merge right now) and theoretical merges (what free
rearrangement would allow).

There is also a **drop simulator** (new block attaches below the bottom tile and
merges upward) and a **column ranker** for the next block(s) you are offered.

### Screenshot reader

1. Upload, drag-drop or paste a screenshot (full phone screen or a cropped board).
2. The grid is detected automatically; if it is off, tweak the four sliders.
3. Press **Read tiles**. Every filled cell is read twice (different crop, crown
   mask, binarisation); disagreements are re-read with up to ten more variants,
   both polarities and a second engine (LSTM).
4. Green = consensus, amber = check it (single vote, repair, colour conflict or
   off-scale), red = could not read. Tap a cell in the mini-grid to fix it.
5. **Send to Board** feeds the result into the board analyser.

The reader uses Tesseract.js bundled in `vendor/`, running locally. A machine-
learning model runs on the CPU; nothing is uploaded.

### Ladder stepper

Walk the whole progression from `2` through `aa` … `zz` (2^1 … 2^7055) and jump beyond
to `aaa` (2^7056) and up to 2^100,000.

- **Before / current / after** cards show the neighbouring tiles and the merge
  equations: `two 31w → 62w`, `two 62w → 124w`.
- **Arrow keys ← →** and the on-screen Prev/Next buttons step one tile; swipe left or
  right on a phone.
- **Step buttons** jump ±1, ±10 and ±100; the **slider** scrubs the range.
- **Jump box** accepts `2^285`, `285`, `62w`, or a suffix such as `aa`, `zz`, `aaa`
  (a bare suffix lands on the first tile that displays it).
- The **paged table** follows the stepper, highlights the current row, and abbreviates
  huge exact values (click one to expand it). Pages are computed on demand, so `zz`
  and 2^100,000 stay fast.

Key jump targets: `K` = 2^10, `a` = 2^60, `aa` = 2^319, `zz` = 2^7046, `aaa` = 2^7056.

### Offline / installable (PWA)

The site is a full offline PWA, not just a localhost tool:

- **Install**: open the live URL on a phone or desktop and choose *Add to Home
  Screen* / *Install*. The manifest declares a standalone app named M2 Calc.
- **Service worker** (`sw.js`) precaches the app shell, the 24 MB OCR bundle and the
  sample screenshot on first load. After that it runs with **no network at all** —
  board analysis, the ladder stepper and screenshot OCR all work offline.
- The header shows **offline ready** once the cache is complete and **offline · cached**
  when the connection drops.
- App code is network-first (so updates arrive when online); `vendor/` and icons are
  cache-first. Bump `VERSION` in `sw.js` when changing any cached asset.

---

## Notation

The game prints huge numbers as a mantissa plus a suffix:

```
K M B T Q          = 10^3 10^6 10^9 10^12 10^15
a b c … z          = 10^18 … 10^93   (step 3)
aa ab ac …         = 10^96 onward    (base-26, a = 0)
```

So `999Q` rolls over to `1a`, `999z` rolls over to `1aa`, and so on.

**Case matters:** uppercase `K M B T Q` are the short units; lowercase `k m b t q`
are ladder letters (e.g. `q` = 10^66, `Q` = 10^15). The parser accepts either case
for everything else (`W` is read as `w`), and OCR ambiguity is resolved against the
board's median tile.

---

## Math

For a tile of value `2^n`:

| Quantity | Formula |
|---|---|
| blocks of 2 needed | `2^(n-1)` |
| merges needed | `2^(n-1) - 1` |
| score (merged-value rule) | `(n - 1) × 2^n` |
| merges per level `k → k+1` | `2^(n-k-1)` |

Board properties:

| Quantity | Formula |
|---|---|
| total value | sum of all tiles (conserved by merging) |
| highest tile reachable | `2^floor(log2(total))` |
| merges to canonical form | `tiles - popcount(total)` |
| progress to next tile | `total / 2^(floor(log2(total)) + 1)` |

**Worked example** (`2 2 8 8`): total 20, highest reachable 16, tiles 4, popcount
of 20 is 2, so 2 merges canonicalise it.

All arithmetic uses `BigInt`; values here run past 2^1000, far beyond JavaScript's
safe integer range.

---

## Files

```
index.html            the app (UI + wiring)
engine.js             BigInt math, suffix parser, board model, drop simulator, ladder pages
ocr.js                grid detection, tile crops, Tesseract orchestration
fonts/                Instrument Sans + JetBrains Mono (OFL, licences included)
manifest.webmanifest  PWA manifest (installable, standalone)
sw.js                 service worker: precaches the shell + OCR bundle for offline
icons/                app icons (192, 512, maskable, apple-touch)
serve.js              tiny static server (needed for the OCR worker)
start.bat             double-click launcher
vendor/               tesseract.min.js, worker, WASM cores, eng.traineddata.gz
sample.jpeg           the screenshot used as the OCR fixture
test/
  engine.test.js     43 unit tests (Node, no browser)
  browser.test.js    37 end-to-end tests (Playwright + system Chrome), incl. the Ladder stepper
  robustness.test.js 39 tests: scaled, cropped, crowned gradient tiles, j/k suffixes, sparse columns, low-res, manual edit
  offline.test.js     9 tests: service worker, precache, offline reload, offline OCR
  layout.test.js     32 checks: fonts load, no horizontal overflow at 1440/1024/820/768/390
  sample-large.png   1080×2400 scaled screenshot
  sample-crop.png    700×1010 cropped board
  sample-brown.png   synthetic brown crowned tile (121v)
  sample-jk.png      synthetic j/k board with a crowned 93k
  sample-sparse.png  only columns 1 and 4 populated
  sample-lowres.png  360×800 downscale of the sample
```

---

## Tests

```bash
npm install                 # playwright-core for the browser tests
npm test                    # engine unit tests

npm start                   # terminal 1: the local server
npm run test:browser        # terminal 2: end-to-end + OCR + ladder stepper
npm run test:robust         # terminal 2: robustness
npm run test:offline        # terminal 2: service worker + offline OCR
npm run test:layout         # terminal 2: fonts + responsive overflow check
```

Current results: **43 + 37 + 39 + 9 + 32 = 160 passing**.

The app also has a built-in self-test: open <http://localhost:8099/?test=1>.

The tile reader (OCR engine v2) is built around agreement rather than a single
read:

- **Grid fit** derives the square pitch from the tiles themselves and fits the
  5-column grid, so empty columns no longer shift the board; cropped boards and
  low-resolution screenshots are handled.
- **Occupancy** compares each cell with the gap around it; borderline (dim/low
  contrast) cells are still sent to OCR, and only promoted to tiles when two
  hypotheses agree.
- **Two reads per tile** with different crops, crown masks, Otsu binarisation and
  polarity. Disagreements trigger up to ten more hypotheses, including a
  **second OCR engine (LSTM)** alongside the legacy engine.
- **Weighted voting** uses confidence, display-window validity (snap to the
  power of two), distance from the board median and **learned colour → value
  clusters**.
- **Repair** matches residual OCR slips against the real tile names around the
  median (`3lw` → `31w`, `121vl` → `121v`, `182i` → `182j`).
- **Status** is green `ok`, amber `check` or red `fail`; every value stays
  editable in the mini-grid before it reaches the calculator.

---

## Design

The interface follows the direction in [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill):
a quiet near-black ground, warm ink, one gold accent taken from the game's yellow
tile, and a type pairing of Instrument Sans for copy and JetBrains Mono for numbers.
Sections are separated by space and hairlines rather than stacked cards, labels are
sentence case, and each view has one filled primary action. Both fonts are bundled
locally (SIL Open Font License, see `fonts/`), so type renders the same offline.

---

## Limits and assumptions

- **OCR is not magic.** On the included screenshot it reads 9/9 tiles at 720×1600,
  1080×2400 and cropped, but a different skin, a heavy ad overlay or a very low
  resolution screenshot can still need manual corrections. The green/amber/red
  overlay exists for exactly that reason.
- **Scoring rule.** M2 Blocks does not document its score formula. The tool uses
  the 2048 convention (score = merged tile value) and shows the formula it used.
- **Reachability** assumes tiles can be merged freely; columns and empty space can
  make the theoretical maximum unreachable. The board tab labels it *theoretical*.
- **Column direction** is top → bottom and a dropped block attaches below the
  bottom tile, merging upward, matching the game's board.
- The crown on the `1x` tile is decorative; it is treated as a normal value.

---

M2 Blocks is a game by Guru Puzzle Game. This is an unofficial fan calculator.
