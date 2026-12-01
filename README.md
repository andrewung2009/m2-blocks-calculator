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
| **Reference** | — | the full 2^1 … 2^330 ladder and formulas |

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
3. Press **Read tiles**. Every filled cell is cropped, contrast-normalised and OCR'd.
4. Green = confident, amber = check it, red = could not read. Tap a cell in the
   mini-grid to fix it.
5. **Send to Board** feeds the result into the board analyser.

The reader uses Tesseract.js bundled in `vendor/`, running locally.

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
index.html        the app (UI + wiring)
engine.js         BigInt math, suffix parser, board model, drop simulator
ocr.js            grid detection, tile crops, Tesseract orchestration
serve.js          tiny static server (needed for the OCR worker)
start.bat         double-click launcher
vendor/           tesseract.min.js, worker, WASM cores, eng.traineddata.gz
sample.jpeg       the screenshot used as the OCR fixture
test/
  engine.test.js     38 unit tests (Node, no browser)
  browser.test.js    19 end-to-end tests (Playwright + system Chrome)
  robustness.test.js 25 tests: scaled, cropped, crowned gradient tiles, j/k suffixes, manual edit
  sample-large.png   1080×2400 scaled screenshot
  sample-crop.png    700×1010 cropped board
  sample-brown.png   synthetic brown crowned tile (121v)
  sample-jk.png      synthetic j/k board with a crowned 93k
```

---

## Tests

```bash
npm install                 # playwright-core for the browser tests
npm test                    # engine unit tests

npm start                   # terminal 1: the local server
npm run test:browser        # terminal 2: end-to-end + OCR
npm run test:robust         # terminal 2: robustness
```

Current results: **38 + 19 + 25 = 82 passing**.

The app also has a built-in self-test: open <http://localhost:8099/?test=1>.

The OCR path specifically covers crowned tiles with gradient fills and the letter
suffixes: the occupancy check compares each cell against the gap around it instead
of requiring a flat colour, lowercase suffixes are kept as ladder letters (`1k` is
10^48, not 10^3), and the repair pass fixes stray strokes (`121vl` → `121v`) and
look-alikes (`182i` → `182j`).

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
