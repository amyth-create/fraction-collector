"""Frames + soundtrack -> brag.mp4, with the poster baked in as frame 0."""
import os
import shutil
import subprocess
import sys

from PIL import Image

WORK = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(WORK)
sys.path.insert(0, os.path.join(WORK, "pydeps"))
try:
    import imageio_ffmpeg
    FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
except ImportError:
    FFMPEG = shutil.which("ffmpeg")

FPS = 30
POSTER_AT = 19.0          # a settled frame of the outro

frames = os.path.join(WORK, "frames")
poster = Image.open(os.path.join(frames, f"f{int(POSTER_AT * FPS):04d}.png")).convert("RGB")
poster.save(os.path.join(OUT, "brag.jpg"), quality=92)

# Frame 0 is replaced, not added, so the length and the sound stay in step.
seq = os.path.join(WORK, "frames", "seq")
os.makedirs(seq, exist_ok=True)
poster.save(os.path.join(seq, "f0000.png"))

subprocess.run([
    FFMPEG, "-y", "-loglevel", "error",
    "-framerate", str(FPS), "-i", os.path.join(seq, "f0000.png"),
    "-framerate", str(FPS), "-start_number", "1", "-i", os.path.join(frames, "f%04d.png"),
    "-i", os.path.join(WORK, "soundtrack.wav"),
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]",
    "-map", "[v]", "-map", "2:a",
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-r", str(FPS),
    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-t", "20",
    os.path.join(OUT, "brag.mp4"),
], check=True)

probe = subprocess.run([FFMPEG, "-i", os.path.join(OUT, "brag.mp4"), "-map", "0:v", "-c", "copy", "-f", "null", "-"],
                       capture_output=True, text=True).stderr
print([l.strip() for l in probe.splitlines() if "Duration" in l or "Stream" in l or l.startswith("frame=")])
print(os.path.getsize(os.path.join(OUT, "brag.mp4")), "bytes")
