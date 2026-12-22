"""Build small PDFs with a real text layer, using only the Python standard library.

Two uses in the M0 spikes:
  sample  - a three-page, two-column paper-like PDF for the reader spike.
  padded  - a valid PDF padded to a chosen size, for the Notion upload test.

Usage:
  python make_pdf.py sample <out.pdf>
  python make_pdf.py padded <out.pdf> --mb 12
"""
from __future__ import annotations

import argparse
import os
import textwrap

PAGE_W, PAGE_H = 595, 842          # A4 in points
LEFT_X, RIGHT_X = 50, 310          # column origins
TOP_Y, BOTTOM_Y = 752, 60
FONT_SIZE, LEADING = 9.5, 12
WRAP_CHARS = 46                    # keeps a 9.5 pt Helvetica line inside a 235 pt column

SENTENCES = [
    "Bayesian optimisation treats method development as a search over gradient time, temperature and pH.",
    "A Gaussian process surrogate predicts the chromatographic response function from a few scouting runs.",
    "The acquisition function balances exploring uncertain regions against exploiting the current best method.",
    "Peak tracking between runs remains the main obstacle, because elution order changes with selectivity.",
    "Retention models based on linear solvent strength theory reduce the number of experiments required.",
    "We compare expected improvement with a batch variant that proposes four injections per iteration.",
    "Resolution of the critical pair improved from 0.8 to 1.9 within twelve automated experiments.",
    "The stopping rule ends the campaign when the predicted gain falls below the run-to-run noise.",
    "Instrument control used the vendor interface, so no manual intervention was needed overnight.",
    "A hybrid approach seeds the surrogate with mechanistic predictions and corrects them with data.",
    "Robustness was checked by perturbing flow rate and column temperature around the optimum.",
    "Limitations include a single stationary phase and a sample with only nine known components.",
]


def _esc(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _column_lines(column_label: str, page: int, start: int, max_lines: int) -> list[str]:
    """Wrapped lines for one column. Each paragraph names its column, so a
    selection that jumps between columns is easy to spot in the quote."""
    lines: list[str] = []
    para = 1
    i = start
    while True:
        body = " ".join(SENTENCES[(i + k) % len(SENTENCES)] for k in range(3))
        text = f"[p{page} {column_label} para {para}] {body}"
        wrapped = textwrap.wrap(text, WRAP_CHARS) + [""]
        if len(lines) + len(wrapped) > max_lines:
            break
        lines += wrapped
        para += 1
        i += 3
    return lines


def _text_block(x: float, y: float, lines: list[str]) -> str:
    out = [f"BT /F1 {FONT_SIZE} Tf {LEADING} TL {x} {y} Td"]
    for line in lines:
        out.append(f"({_esc(line)}) Tj T*")
    out.append("ET")
    return "\n".join(out)


def sample_pages(n_pages: int = 3) -> list[bytes]:
    pages = []
    max_lines = int((TOP_Y - BOTTOM_Y) // LEADING)
    for p in range(1, n_pages + 1):
        parts = []
        if p == 1:
            parts.append(
                "BT /F2 15 Tf 50 800 Td "
                "(Closed-loop Bayesian optimisation of HPLC methods: an M0 test document) Tj ET"
            )
            parts.append(
                "BT /F1 9 Tf 50 782 Td "
                "(Generated sample for the reader spike. Two columns, three pages, real text layer.) Tj ET"
            )
        parts.append(_text_block(LEFT_X, TOP_Y, _column_lines("left", p, p * 2, max_lines)))
        parts.append(_text_block(RIGHT_X, TOP_Y, _column_lines("right", p, p * 2 + 5, max_lines)))
        parts.append(f"BT /F1 8 Tf 290 32 Td (page {p}) Tj ET")
        pages.append("\n".join(parts).encode("latin-1"))
    return pages


def build_pdf(pages: list[bytes], pad_bytes: int = 0) -> bytes:
    """Assemble a PDF 1.4 file. `pad_bytes` adds an unreferenced stream of
    random bytes, which makes the file larger without changing what it shows."""
    n = len(pages)
    objs: list[bytes] = []
    kids = " ".join(f"{5 + 2 * i} 0 R" for i in range(n))
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(f"<< /Type /Pages /Kids [{kids}] /Count {n} >>".encode())
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    for i, content in enumerate(pages):
        objs.append(
            (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W} {PAGE_H}] "
                f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {6 + 2 * i} 0 R >>"
            ).encode()
        )
        objs.append(b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream")
    if pad_bytes > 0:
        pad = os.urandom(pad_bytes)
        objs.append(b"<< /Length %d >>\nstream\n" % len(pad) + pad + b"\nendstream")

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for num, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % num + body + b"\nendobj\n"
    xref_at = len(out)
    out += b"xref\n0 %d\n" % (len(objs) + 1)
    out += b"0000000000 65535 f \n"
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref_at)
    return bytes(out)


def sample_pdf() -> bytes:
    return build_pdf(sample_pages())


def padded_pdf(total_bytes: int) -> bytes:
    base = build_pdf(sample_pages(1))
    pad = max(0, total_bytes - len(base) - 64)
    return build_pdf(sample_pages(1), pad_bytes=pad)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kind", choices=["sample", "padded"])
    ap.add_argument("out")
    ap.add_argument("--mb", type=float, default=1.0, help="target size in MiB for 'padded'")
    args = ap.parse_args()
    data = sample_pdf() if args.kind == "sample" else padded_pdf(int(args.mb * 1024 * 1024))
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "wb") as fh:
        fh.write(data)
    print(f"wrote {args.out} ({len(data):,} bytes)")


if __name__ == "__main__":
    main()
