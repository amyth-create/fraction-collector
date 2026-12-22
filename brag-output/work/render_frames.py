"""Render the composition: stills for checking, or every frame for the video.
  python render_frames.py stills 1.0 6.3 ...     -> stills/t-<time>.png
  python render_frames.py all                    -> frames/f0000.png ...
"""
import os
import sys
import time

from cdp import BASE, WORK, Browser, start_server

FPS, DURATION = 30, 20


def main():
    mode = sys.argv[1]
    server = start_server()
    b = Browser(1920, 1080, 1)
    try:
        b.send("Emulation.setEmulatedMedia", features=[{"name": "prefers-color-scheme", "value": "light"}])
        b.goto(f"{BASE}/brag-output/work/comp/index.html")
        b.wait("window.ready === true", 40)
        if mode == "stills":
            out = os.path.join(WORK, "stills")
            os.makedirs(out, exist_ok=True)
            for arg in sys.argv[2:]:
                t = float(arg)
                b.js(f"window.seek({t})")
                b.shot(os.path.join(out, f"t-{t:05.2f}.png"))
            print("stills:", len(sys.argv) - 2)
        else:
            out = os.path.join(WORK, "frames")
            os.makedirs(out, exist_ok=True)
            start = time.time()
            for i in range(FPS * DURATION):
                b.js(f"window.seek({i / FPS:.5f})")
                b.shot(os.path.join(out, f"f{i:04d}.png"))
                if i % 100 == 0:
                    print(i, f"{time.time() - start:.0f}s", flush=True)
            print("frames:", FPS * DURATION, f"{time.time() - start:.0f}s")
    finally:
        b.close()
        server.shutdown()


main()
