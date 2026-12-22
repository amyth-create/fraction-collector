# Fraction Collector: launch video plan

Made with the `/brag-slim` skill from https://github.com/latent-spaces/brag.
Landscape 1920×1080, 30 fps, 20 s, tone `default`.

## Angle

A fraction collector is the lab instrument that splits a mixture into separate tubes.
The app does the same to a paper: each highlight colour is a kind of note the reader
names, and the export sorts the notes into those kinds.

- **What it is:** a PDF reader for tablets that turns highlights, boxed figures and short notes into Markdown or Word.
- **Who it is for:** people who read papers and keep notes in a repository.
- **What sets it apart:** the colour is the data type, and the reader chooses what each colour means.
- **Hook:** "Every paper is a mixture."
- **Punchline:** "Read once. Keep the fractions that matter."

## Visual identity

Taken from `webapp/css/app.css`: background `#eceae4`, surface `#fbfaf7`, ink `#1f1d1a`,
muted `#6b665c`, highlight palette yellow `245 196 0`, green `52 181 86`, red `239 75 63`,
blue `47 134 246`. Type is the app's own `system-ui` stack.

The app scenes load the app's real stylesheets and build the top bar, the "Highlight as"
bar, the notes panel and the export dialog from the real `webapp/index.html` markup.
The page is the bundled sample paper, rendered by the app. The Markdown in the export
scene is written by the app's own `buildMarkdown`.

## Storyboard

Music is 120 BPM, so one beat is 0.5 s (15 frames). Every cut is on a beat.

| Time | Beats | Scene | What happens |
|---|---|---|---|
| 0.0–2.5 | 5 | Hook | Dark wall of paper pages drifting. "Every paper is a mixture." The word "mixture" splits into the four colours. |
| 2.5–5.0 | 5 | Reveal | "Fraction Collector. The PDF reader that separates what matters." The four data-type chips drop in, one per half beat. |
| 5.0–9.5 | 9 | Highlight | On a tablet: drag across a sentence, the "Highlight as" bar appears, tap "Important point", the note lands in the panel. Two more highlights follow in other colours. |
| 9.5–13.0 | 7 | Figure | Tap Figure, drag a box around the diagram, the crop flies into the notes panel as an image. |
| 13.0–16.5 | 7 | Export | Tap Export. The dialog opens and the Markdown preview scrolls through one heading per colour. |
| 16.5–20.0 | 7 | Outro | Name, punchline, and four test tubes filling, one per data type. |

## Notes

- The sample paper's first page shows author names and email addresses, so the video uses page 2, which has none.
- The paper's title is shown in the top bar. The sample file has no title of its own, so the app would show "sample-paper" there.
- The video skips the editor dialog that opens after a figure is boxed.
- Sound was synthesized for this video (`work/synth_audio.py`). No samples or bundled music.

## Rebuild

From `brag-output/work`, with Microsoft Edge installed and an ffmpeg at hand:

1. `python explore.py` and `python capture_assets.py` collect the page images, sentence positions, figure crop and Markdown from the running app.
2. `python synth_audio.py` writes the soundtrack.
3. `python render_frames.py all` renders the 600 frames from `comp/index.html`.
4. `python encode.py` writes `brag.mp4` and `brag.jpg`.
