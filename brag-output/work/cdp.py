"""Tiny helper: a static file server for the repo plus headless Edge driven over
the DevTools protocol. Used by capture_assets.py and render_frames.py."""
import base64
import functools
import http.server
import json
import os
import shutil
import subprocess
import threading
import time
import urllib.request

from websockets.sync.client import connect

WORK = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(WORK))
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
HTTP_PORT = 8791
CDP_PORT = 9333
BASE = f"http://127.0.0.1:{HTTP_PORT}"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def start_server():
    handler = functools.partial(QuietHandler, directory=REPO)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", HTTP_PORT), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class Browser:
    def __init__(self, width=1920, height=1080, scale=1):
        self.profile = os.path.join(WORK, "edge-profile")
        shutil.rmtree(self.profile, ignore_errors=True)
        self.proc = subprocess.Popen([
            EDGE, "--headless=new", f"--remote-debugging-port={CDP_PORT}",
            f"--user-data-dir={self.profile}", "--hide-scrollbars", "--no-first-run",
            "--force-color-profile=srgb", "--disable-features=Translate",
            "--remote-allow-origins=*", f"--window-size={width},{height}", "about:blank",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        target = None
        for _ in range(100):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json") as r:
                    pages = [t for t in json.load(r) if t["type"] == "page"]
                if pages:
                    target = pages[0]
                    break
            except OSError:
                pass
            time.sleep(0.1)
        if not target:
            raise RuntimeError("Edge did not start")
        self.ws = connect(target["webSocketDebuggerUrl"], max_size=None)
        self.n = 0
        self.send("Page.enable")
        self.send("Runtime.enable")
        self.viewport(width, height, scale)

    def send(self, method, **params):
        self.n += 1
        self.ws.send(json.dumps({"id": self.n, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.n:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg["result"]

    def viewport(self, width, height, scale=1):
        self.send("Emulation.setDeviceMetricsOverride", width=width, height=height,
                  deviceScaleFactor=scale, mobile=False)

    def goto(self, url):
        self.send("Page.navigate", url=url)

    def js(self, expression):
        r = self.send("Runtime.evaluate", expression=expression, awaitPromise=True,
                      returnByValue=True)
        if "exceptionDetails" in r:
            raise RuntimeError(json.dumps(r["exceptionDetails"])[:1500])
        return r["result"].get("value")

    def wait(self, expression, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            try:
                if self.js(expression):
                    return
            except RuntimeError:
                pass
            time.sleep(0.15)
        raise TimeoutError(expression)

    def shot(self, path=None, clip=None, fmt="png"):
        params = {"format": fmt, "optimizeForSpeed": True}
        if fmt == "jpeg":
            params["quality"] = 95
        if clip:
            params["clip"] = {**clip, "scale": 1}
        data = base64.b64decode(self.send("Page.captureScreenshot", **params)["data"])
        if path:
            with open(path, "wb") as f:
                f.write(data)
        return data

    def close(self):
        try:
            self.send("Browser.close")
        except Exception:
            pass
        try:
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()
