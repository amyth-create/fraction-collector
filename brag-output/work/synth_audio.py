"""Compose the soundtrack: music and effects as one piece, C major, 120 BPM.
Every note and effect sits on the same grid as the picture (1 beat = 0.5 s = 15 frames)."""
import os
import wave

import numpy as np
from scipy.signal import butter, sosfilt

SR = 44100
DUR = 20.0
N = int(SR * DUR)
BEAT = 0.5
rng = np.random.default_rng(7)

L = np.zeros(N)
R = np.zeros(N)


def hz(note):
    """'A4' -> 440.0"""
    names = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
    n, rest = names[note[0]], note[1:]
    if rest[0] in "#b":
        n += 1 if rest[0] == "#" else -1
        rest = rest[1:]
    return 440.0 * 2 ** ((n - 9 + (int(rest) - 4) * 12) / 12)


def add(sig, at, gain=1.0, pan=0.0):
    i = int(round(at * SR))
    if i >= N:
        return
    sig = sig[: N - i] * gain
    L[i:i + len(sig)] += sig * np.sqrt((1 - pan) / 2)
    R[i:i + len(sig)] += sig * np.sqrt((1 + pan) / 2)


def tt(length):
    return np.arange(int(SR * length)) / SR


def filt(sig, kind, freq, order=2):
    return sosfilt(butter(order, freq, kind, fs=SR, output="sos"), sig)


def env(length, attack=0.004, decay=4.0):
    t = tt(length)
    return np.minimum(t / attack, 1.0) * np.exp(-decay * t)


def fade_edges(sig, a=0.01, b=0.03):
    n = len(sig)
    out = sig.copy()
    ia, ib = int(SR * a), int(SR * b)
    out[:ia] *= np.linspace(0, 1, ia)
    out[n - ib:] *= np.linspace(1, 0, ib)
    return out


# ------------------------------------------------------------ instruments

def kick(gain=1.0):
    t = tt(0.32)
    f = 46 + 95 * np.exp(-38 * t)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-11 * t) * gain


def snap():
    t = tt(0.14)
    n = filt(rng.standard_normal(len(t)), "bandpass", [1400, 3600])
    return n * np.exp(-34 * t) * 0.9


def hat(open_=False):
    t = tt(0.12 if open_ else 0.05)
    n = filt(rng.standard_normal(len(t)), "highpass", 7500)
    return n * np.exp(-(28 if open_ else 80) * t)


def marimba(note, length=0.7, bright=0.35):
    """Soft mallet: a sine with a quick upper partial. Used for melody and for every UI sound."""
    f, t = hz(note), tt(length)
    body = np.sin(2 * np.pi * f * t) * np.exp(-7 * t)
    top = np.sin(2 * np.pi * f * 4 * t) * np.exp(-26 * t) * bright
    return (body + top) * np.minimum(t / 0.003, 1.0)


def bass(note, length=0.24):
    f, t = hz(note), tt(length)
    s = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * 2 * f * t) + 0.12 * np.sin(2 * np.pi * 3 * f * t)
    return fade_edges(s * np.exp(-5 * t), 0.004, 0.03)


def pad(notes, length):
    t = tt(length)
    out = np.zeros(len(t))
    for note in notes:
        f = hz(note)
        for det in (-0.004, 0.0, 0.004):
            ph = 2 * np.pi * f * (1 + det) * t
            out += np.sin(ph) + 0.3 * np.sin(2 * ph) + 0.12 * np.sin(3 * ph)
    out = filt(out / (3 * len(notes)), "lowpass", 2800)
    return fade_edges(out, 0.12, 0.35)


def drop(note, length=0.5):
    """A droplet: the mallet note with a tiny upward bend at the start."""
    f, t = hz(note), tt(length)
    bend = 1 - 0.28 * np.exp(-60 * t)
    s = np.sin(2 * np.pi * np.cumsum(f * bend) / SR) * np.exp(-9 * t)
    return s * np.minimum(t / 0.003, 1.0)


def swish(length, lo=900, hi=5200, up=True):
    """Soft band of noise that glides; the sound of a highlighter or a drag."""
    t = tt(length)
    n = rng.standard_normal(len(t))
    out = np.zeros(len(t))
    steps = 24
    edges = np.linspace(0, len(t), steps + 1).astype(int)
    for k in range(steps):
        x = (k + 0.5) / steps
        c = lo * (hi / lo) ** (x if up else 1 - x)
        seg = filt(n, "bandpass", [c * 0.8, c * 1.25])
        w = np.zeros(len(t))
        a, b = edges[k], edges[k + 1]
        w[a:b] = 1
        out += seg * np.convolve(w, np.hanning(int(SR * 0.03)) / (SR * 0.015), "same")
    return out * np.sin(np.pi * np.linspace(0, 1, len(t))) ** 1.2


def tick():
    t = tt(0.03)
    return filt(rng.standard_normal(len(t)), "bandpass", [2500, 6000]) * np.exp(-140 * t)


# ------------------------------------------------------------ the arrangement
# Bars are four beats and start at 0.5 s, so the reveal (2.5) and the outro (16.5) land on a bar line.
CHORDS = [  # start, bass root, pad, mallet notes
    (0.5, "A1", ["A3", "E4"], []),
    (2.5, "F2", ["F3", "A3", "C4", "E4"], ["A4", "C5", "E5"]),
    (4.5, "G2", ["G3", "B3", "D4"], ["B4", "D5", "G5"]),
    (6.5, "A2", ["A3", "C4", "E4", "G4"], ["C5", "E5", "A5"]),
    (8.5, "C2", ["G3", "C4", "E4"], ["C5", "E5", "G5"]),
    (10.5, "F2", ["F3", "A3", "C4", "E4"], ["A4", "C5", "E5"]),
    (12.5, "G2", ["G3", "B3", "D4"], ["B4", "D5", "G5"]),
    (14.5, "A2", ["A3", "C4", "E4", "G4"], ["C5", "E5", "A5"]),
    (16.5, "C2", ["C3", "G3", "C4", "E4", "D5"], ["C5", "E5", "G5"]),
    (18.5, "C2", ["C3", "G3", "C4", "E4", "D5"], ["C5", "E5", "G5"]),
]

# pads
add(pad(["A2", "E3", "A3"], 2.3), 0.2, 0.16)
for start, _, notes, _ in CHORDS[1:]:
    add(pad(notes, 2.25 if start < 18.5 else 1.5), start, 0.30 if 5.0 <= start < 16.5 else 0.36)

# hook: a low pulse and a tick that gathers, then a breath in before the reveal
for i, t0 in enumerate(np.arange(0.0, 2.5, 0.5)):
    add(kick(0.55), t0, 0.5)
for i, t0 in enumerate(np.arange(1.0, 2.5, 0.25)):
    add(hat(), t0, 0.05 + 0.02 * i, pan=0.2)
add(marimba("A3", 1.0, 0.2), 0.0, 0.22)
add(marimba("E4", 1.0, 0.2), 1.5, 0.2)                    # "mixture" splits into colours
add(swish(0.55, 700, 6000), 1.95, 0.11)                   # lift into the reveal

BUS = [(L.copy(), R.copy())]            # after pads and hook

# drums
for t0 in np.arange(2.5, 16.5, 0.5):
    groove = t0 >= 5.0
    if groove or t0 in (2.5, 3.5, 4.5):
        add(kick(), t0, 0.62 if groove else 0.55)
    if groove and int(round((t0 - 0.5) / 0.5)) % 2 == 1:
        add(snap(), t0, 0.26, pan=-0.1)
for t0 in np.arange(5.0, 16.5, 0.25):
    off = int(round(t0 / 0.25)) % 2 == 1
    add(hat(open_=off and int(round(t0 / 0.25)) % 8 == 7), t0, 0.15 if off else 0.09, pan=0.25)
for t0 in (16.5, 17.5, 18.5):
    add(kick(), t0, 0.55)

BUS.append((L.copy(), R.copy()))       # after drums

# bass: root on the beat, octave pickup on the last "and" of each bar
for start, root, _, _ in CHORDS[1:]:
    if start < 5.0 and start != 4.5:
        add(bass(root, 0.9), start, 0.26)
        continue
    if start >= 16.5:
        add(bass(root, 1.6), start, 0.3)
        continue
    for k in range(8):
        t0 = start + k * 0.25
        if t0 < 5.0:
            continue
        if k in (0, 3, 4, 6):
            add(bass(root), t0, 0.3)
        elif k == 7:
            add(bass(root[0] + str(int(root[1]) + 1), 0.2), t0, 0.2)

BUS.append((L.copy(), R.copy()))       # after bass

# mallet line: a small figure on the chord tones, eighth notes, quiet under the effects
PATTERN = [0, 2, 1, 2, 0, 2, 1, None]
for start, _, _, notes in CHORDS[2:8]:
    for k, idx in enumerate(PATTERN):
        t0 = start + k * 0.25
        if idx is None or t0 < 5.0 or t0 >= 16.5:
            continue
        add(marimba(notes[idx], 0.5, 0.25), t0, 0.085, pan=-0.3 if k % 2 else 0.3)

BUS.append((L.copy(), R.copy()))       # after the mallet line

# ------------------------------------------------------------ effects, in key and on the grid
# reveal: the four colours drop in
add(marimba("C5", 1.2), 2.5, 0.2)
add(marimba("G5", 1.2), 2.5, 0.12)
for t0, note, pan in [(3.0, "E5", -0.45), (3.25, "G5", -0.15), (3.5, "A5", 0.15), (3.75, "C6", 0.45)]:
    add(drop(note), t0, 0.2, pan)

# highlight a sentence
add(swish(0.53, 1200, 4200), 5.42, 0.075, -0.2)
add(drop("D5", 0.25), 6.0, 0.13)                          # the bar appears
add(tick(), 6.5, 0.2)
add(marimba("G5", 0.6), 6.5, 0.17)                        # pick the type
add(marimba("C5", 0.7), 7.0, 0.15, 0.35)                  # card lands
add(marimba("E5", 0.7), 7.0, 0.11, 0.35)
add(swish(0.16, 1500, 4200), 7.34, 0.06, -0.2)
add(marimba("A5", 0.5), 7.5, 0.15, -0.2)
add(marimba("E5", 0.6), 7.75, 0.12, 0.35)
add(swish(0.17, 1500, 4200), 8.08, 0.06, -0.2)
add(marimba("G5", 0.5), 8.25, 0.15, -0.2)
add(marimba("D5", 0.6), 8.5, 0.12, 0.35)

# box a figure
add(tick(), 9.75, 0.2)
add(marimba("E5", 0.4), 9.75, 0.12)
add(swish(0.9, 600, 3000), 10.05, 0.075)
add(marimba("C5", 0.5), 11.0, 0.14)                       # release
add(swish(0.42, 3200, 900, up=False), 11.07, 0.05, 0.2)   # the crop travels
add(marimba("G5", 0.9), 11.5, 0.17, 0.35)                 # and lands
add(marimba("C6", 0.9), 11.5, 0.11, 0.35)

# export
add(tick(), 13.25, 0.2)
add(marimba("D5", 0.4), 13.25, 0.12)
add(drop("G5", 0.4), 13.5, 0.15)                          # the sheet opens
for i, t0 in enumerate(np.arange(14.5, 16.0, 0.125)):
    add(tick(), t0, 0.035 + 0.012 * (i % 2), pan=0.3)     # the Markdown scrolls by
add(swish(0.45, 800, 5200), 16.03, 0.09)                  # lift into the outro

# outro: one warm chord, then each fraction fills
for note, g in [("C4", 0.2), ("G4", 0.15), ("E5", 0.15), ("D5", 0.08)]:
    add(marimba(note, 1.6), 16.5, g)
for t0, note, pan in [(17.0, "C5", -0.45), (17.25, "E5", -0.15), (17.5, "G5", 0.15), (17.75, "C6", 0.45)]:
    add(drop(note, 0.7), t0, 0.19, pan)
for note, g in [("E5", 0.11), ("G5", 0.1), ("C6", 0.1)]:
    add(marimba(note, 1.8), 18.0, g)
add(marimba("C5", 1.5), 18.5, 0.12)

# ------------------------------------------------------------ mix
BUS.append((L, R))
GAINS = [1.45, 0.72, 0.62, 1.9, 1.5]     # pads+hook, drums, bass, mallet line, effects
mix = np.zeros((N, 2))
prev = (np.zeros(N), np.zeros(N))
for (l, r), g in zip(BUS, GAINS):
    mix[:, 0] += (l - prev[0]) * g
    mix[:, 1] += (r - prev[1]) * g
    prev = (l, r)
mix = sosfilt(butter(2, 28, "highpass", fs=SR, output="sos"), mix, axis=0)
mix = np.tanh(mix * 1.55) / np.tanh(1.55)                 # gentle glue, rounds the peaks
mix *= 0.89 / np.abs(mix).max()
tail = int(SR * 0.9)
mix[-tail:] *= np.linspace(1, 0, tail)[:, None] ** 1.5
mix[: int(SR * 0.01)] *= np.linspace(0, 1, int(SR * 0.01))[:, None]

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "soundtrack.wav")
with wave.open(out, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((mix * 32767).astype("<i2").tobytes())
rms = np.sqrt((mix ** 2).mean())
print(out, f"{len(mix) / SR:.2f}s peak={np.abs(mix).max():.2f} rms={20 * np.log10(rms):.1f} dBFS")
for a in range(0, 20, 2):
    seg = mix[a * SR:(a + 2) * SR]
    print(f"  {a:2d}-{a + 2:2d}s rms={20 * np.log10(np.sqrt((seg ** 2).mean()) + 1e-9):.1f}")
