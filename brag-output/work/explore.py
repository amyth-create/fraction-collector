"""Open the real app with its sample paper, save the first pages as images and
print where the figure captions are."""
import base64
import json
import os

from cdp import BASE, WORK, Browser, start_server

server = start_server()
b = Browser(1280, 720, 2)
try:
    b.goto(f"{BASE}/webapp/index.html")
    b.wait("window.fractionCollector && document.readyState === 'complete'")
    b.js("window.fractionCollector.openSample()")
    b.wait("""(() => { const d = document.getElementById('viewerFrame').contentDocument;
        return d && d.querySelectorAll('.page .textLayer span').length > 50; })()""", 60)
    for n in (1, 2, 3, 4):
        b.js(f"window.fractionCollector.reader.setPage({n})")
        b.wait(f"""(() => {{ const d = document.getElementById('viewerFrame').contentDocument;
            const p = d.querySelector('.page[data-page-number="{n}"]');
            return p.querySelector('canvas') && p.querySelectorAll('.textLayer span').length > 20
              && p.dataset.loaded === 'true'; }})()""", 60)
        b.js("new Promise(r => setTimeout(r, 700))")
        info = b.js(f"""(() => {{
          const d = document.getElementById('viewerFrame').contentDocument;
          const p = d.querySelector('.page[data-page-number="{n}"]');
          const pr = p.getBoundingClientRect();
          const caps = [...p.querySelectorAll('.textLayer span')]
            .filter(s => /^Figure \\d+\\./.test(s.textContent.trim()))
            .map(s => {{ const r = s.getBoundingClientRect();
              return [s.textContent.slice(0, 60), +((r.left - pr.left) / pr.width).toFixed(3), +((r.top - pr.top) / pr.height).toFixed(3)]; }});
          const c = p.querySelector('canvas');
          return {{size: [c.width, c.height], caps, png: c.toDataURL('image/png')}};
        }})()""")
        png = base64.b64decode(info.pop("png").split(",", 1)[1])
        with open(os.path.join(WORK, "assets", f"page{n}.png"), "wb") as f:
            f.write(png)
        print(n, json.dumps(info))
finally:
    b.close()
    server.shutdown()
