"""Collect the real material for the video from the running app:
the rendered page, where the chosen sentences sit on it, the figure crop, and
the Markdown the app's own exporter writes for those notes."""
import base64
import io
import json
import os

import numpy as np
from PIL import Image

from cdp import BASE, WORK, Browser, start_server

ASSETS = os.path.join(WORK, "assets")
PAGE = 2
TITLE = "Trace-based Just-in-Time Type Specialization for Dynamic Languages"

# colour -> (first words, last words) of the sentence to highlight on page 2
PICKS = {
    "green": ("We solve the nested loop problem", "trees."),
    "yellow": ("These techniques allow a VM", "trace trees."),
    "red": ("In essence, this is a form", "cache."),
}

# The same sentences as plain text (the text layer has no spaces at line ends).
QUOTES = {
    "green": "We solve the nested loop problem by recording nested trace trees.",
    "yellow": "These techniques allow a VM to dynamically translate a program to nested, type-specialized trace trees.",
    "red": "In essence, this is a form of unintended tail duplication, which can easily overflow the code cache.",
}

FIND = r"""
(([page, start, end]) => {
  const d = document.getElementById('viewerFrame').contentDocument;
  const p = d.querySelector(`.page[data-page-number="${page}"]`);
  const ref = p.querySelector('canvas').getBoundingClientRect();
  const walker = d.createTreeWalker(p.querySelector('.textLayer'), NodeFilter.SHOW_TEXT);
  const chars = [];            // one entry per non-space character
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    for (let i = 0; i < n.data.length; i++)
      if (!/\s/.test(n.data[i])) chars.push([n, i, n.data[i]]);
  const hay = chars.map(c => c[2]).join('');
  const squash = s => s.replace(/\s+/g, '');
  const a = hay.indexOf(squash(start));
  const b = hay.indexOf(squash(end), a) + squash(end).length - 1;
  if (a < 0 || b < a) return null;
  const range = d.createRange();
  range.setStart(chars[a][0], chars[a][1]);
  range.setEnd(chars[b][0], chars[b][1] + 1);
  const lines = [];
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 4) continue;
    const mid = (r.top + r.bottom) / 2;
    const line = lines.find(l => Math.abs(l.mid - mid) < 5);
    if (line) { line.x1 = Math.min(line.x1, r.left); line.x2 = Math.max(line.x2, r.right);
                line.y1 = Math.min(line.y1, r.top); line.y2 = Math.max(line.y2, r.bottom); }
    else lines.push({mid, x1: r.left, x2: r.right, y1: r.top, y2: r.bottom});
  }
  lines.sort((m, n) => m.mid - n.mid);
  return {
    quote: range.toString(),
    rects: lines.map(l => [(l.x1 - ref.left) / ref.width, (l.y1 - ref.top) / ref.height,
                           (l.x2 - ref.left) / ref.width, (l.y2 - ref.top) / ref.height]),
  };
})
"""


server = start_server()
b = Browser(1280, 720, 2)
try:
    b.goto(f"{BASE}/webapp/index.html")
    b.wait("window.fractionCollector && document.readyState === 'complete'")
    b.js("window.fractionCollector.openSample()")
    b.wait("""(() => { const d = document.getElementById('viewerFrame').contentDocument;
        return window.fractionCollector.state.paper && d && d.querySelectorAll('.page .textLayer span').length > 50; })()""", 60)
    b.js(f"window.fractionCollector.reader.setPage({PAGE})")
    b.wait(f"""(() => {{ const d = document.getElementById('viewerFrame').contentDocument;
        const p = d.querySelector('.page[data-page-number="{PAGE}"]');
        return p && p.querySelector('canvas') && p.querySelectorAll('.textLayer span').length > 20; }})()""", 60)
    b.js("new Promise(r => setTimeout(r, 900))")

    page = b.js(f"""(() => {{
      const d = document.getElementById('viewerFrame').contentDocument;
      const c = d.querySelector('.page[data-page-number="{PAGE}"] canvas');
      const r = c.getBoundingClientRect();
      return {{w: r.width, h: r.height, png: c.toDataURL('image/png')}};
    }})()""")
    png = base64.b64decode(page.pop("png").split(",", 1)[1])
    img = Image.open(io.BytesIO(png)).convert("RGB")
    img.save(os.path.join(ASSETS, "page.png"))

    marks, quotes = {}, {}
    for colour, (start, end) in PICKS.items():
        hit = b.js(FIND + "(" + json.dumps([PAGE, start, end]) + ")")
        if not hit:
            raise SystemExit(f"sentence not found: {start}")
        marks[colour] = [[round(v, 5) for v in r] for r in hit["rects"]]
        quotes[colour] = QUOTES[colour]

    # The figure: everything that is not white in the right column between the two captions.
    a = np.asarray(img)
    H, W = a.shape[:2]
    x0, x1, y0, y1 = int(W * 0.50), int(W * 0.95), int(H * 0.232), int(H * 0.488)
    ink = (a[y0:y1, x0:x1].min(axis=2) < 235)
    ys, xs = np.where(ink)
    pad = int(W * 0.012)
    box = [x0 + xs.min() - pad, y0 + ys.min() - pad, x0 + xs.max() + pad, y0 + ys.max() + pad]
    img.crop(box).save(os.path.join(ASSETS, "figure.png"))
    figure = [round(box[0] / W, 5), round(box[1] / H, 5), round(box[2] / W, 5), round(box[3] / H, 5)]

    info = b.js("(() => { const p = window.fractionCollector.state.paper; return {name: p.name, pages: p.pages}; })()")
    items = [
        {"id": "h-0001", "type": "text", "page": PAGE, "colour": "green", "quote": quotes["green"], "note": "", "created": "1"},
        {"id": "h-0002", "type": "text", "page": PAGE, "colour": "yellow", "quote": quotes["yellow"], "note": "", "created": "2"},
        {"id": "h-0003", "type": "text", "page": PAGE, "colour": "red", "quote": quotes["red"], "note": "", "created": "3"},
        {"id": "f-0004", "type": "figure", "page": PAGE, "colour": "blue", "image": "data:image/png;base64,AA==", "note": "", "created": "4"},
    ]
    out = b.js("""(async (paper, items) => {
      const ex = await import('/webapp/js/exporters.js');
      const st = await import('/webapp/js/store.js');
      const types = st.loadTypes();
      const md = ex.buildMarkdown(paper, items, types, {groupBy: 'type', figures: 'files'});
      const labels = {};
      for (const c of ['yellow', 'green', 'red', 'blue']) labels[c] = ex.typeLabel(types, c);
      return {markdown: md.text, files: md.files.map(f => f.path), labels, slug: ex.slugify(paper.title)};
    })(""" + json.dumps({"title": TITLE, **info}) + "," + json.dumps(items) + ")")

    data = {"title": TITLE, "paper": info, "page": {"n": PAGE, "w": page["w"], "h": page["h"]},
            "marks": marks, "quotes": quotes, "figure": figure, **out}
    with open(os.path.join(ASSETS, "data.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    print(json.dumps({k: v for k, v in data.items() if k != "markdown"}, indent=1))
    print(out["markdown"])
finally:
    b.close()
    server.shutdown()
