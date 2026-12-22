# Fraction Collector

A PDF reader for tablets that separates what matters in a paper. Highlight a
sentence and say what kind of note it is, box the figures you want to keep, pin
short notes to the page, then export everything to Markdown or Word, sorted by
colour.

[![Fraction Collector: watch the 20-second video](brag-output/brag.jpg)](brag-output/brag.mp4)

Click the picture to open the video (`brag-output/brag.mp4`).

## What it does

- **Colour is the data type.** Each highlight colour has a name you choose. The
  defaults are Study notes, Important point, To dive into and For reference.
- **Text, figures and notes.** Select text to highlight it, drag a box around a
  figure to save it as an image, or tap the page to pin a note.
- **Export.** Markdown (with the figures as image files) or a Word file, grouped
  by data type or by page. Each item carries a tag and an ID you can link to.
- **Stays on the device.** Papers and notes are stored in the browser. Nothing
  is uploaded.

## Run the prototype

The web app has no build step. Serve the `webapp` folder and open it:

```
python -m http.server 8770 --bind 127.0.0.1 --directory webapp
```

Then open http://localhost:8770 and choose "Try the sample paper".

## What is in this repository

- `webapp/` is the prototype. It runs the stock PDF.js viewer and adds the
  highlighting, notes and export around it.
- `brag-output/` holds the launch video, its poster, the share text, and the
  scripts that rendered it.
- `spikes/` and `second-brain-reader-plan.md` are earlier experiments.

## Status

A working web prototype. The Android tablet app that wraps it comes next.
