"""Dependency-free PDF 1.4 writer: US Letter, built-in fonts, flowing top-down layout.

`y` is points from the top of the page (converted on output). Text is WinAnsi (cp1252).
"""

import zlib

Color = tuple[float, float, float]
Paint = Color | None

PAGE_W, PAGE_H, MARGIN, CONTENT_W = 612.0, 792.0, 42.0, 528.0
INK: Color = (0.133, 0.133, 0.133)
INK_2: Color = (0.373, 0.373, 0.361)
MUTED: Color = (0.463, 0.463, 0.447)
HAIRLINE: Color = (0.84, 0.84, 0.82)
SURFACE_TINT: Color = (0.955, 0.955, 0.945)
TOTAL_TINT: Color = (0.9, 0.9, 0.88)

FONTS = {"F1": "Helvetica", "F2": "Helvetica-Bold", "F3": "Helvetica-Oblique", "F4": "Courier"}
_BOTTOM = PAGE_H - MARGIN - 16.0
_FONT_OBJS = [
    f"<< /Type /Font /Subtype /Type1 /BaseFont /{n} /Encoding /WinAnsiEncoding >>"
    for n in FONTS.values()
]
_RES = "<< /Font << " + " ".join(f"/{k} {3 + j} 0 R" for j, k in enumerate(FONTS)) + " >> >>"
_DASH = "[3 2] 0 d "

# Helvetica AFM advance widths (1/1000 em) for ASCII 32..126; Oblique matches regular.
_REG = (
    "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 "
    "556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 "
    "722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 "
    "556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 "
    "260 334 584"
)  # fmt: skip
_BOLD = (
    "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 "
    "556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 "
    "722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 "
    "556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 "
    "280 389 584"
)  # fmt: skip
_EXTRA = {"\xb7": 278, "\u2014": 1000, "\u2022": 350, "\u2019": 222, "\u201c": 333, "\u201d": 333}


_W = {
    k: {chr(32 + i): int(w) for i, w in enumerate(v.split())}
    for k, v in (("F1", _REG), ("F2", _BOLD), ("F3", _REG))
}


def text_width(text: str, size: float, font: str = "F1") -> float:
    """Width of `text` in points at `size` (Helvetica AFM metrics; Courier is 0.6 em)."""
    if font == "F4":
        return 0.6 * size * len(text)
    widths = _W[font]
    return sum(widths.get(c, _EXTRA.get(c, 556)) for c in text) * size / 1000


def wrap_text(text: str, max_w: float, size: float, font: str = "F1") -> list[str]:
    """Word-wrap `text` to `max_w` points; keeps `\\n` breaks and splits over-long words."""
    out: list[str] = []
    for para in text.split("\n"):
        cur = ""
        for word in para.split():
            trial = f"{cur} {word}" if cur else word
            if text_width(trial, size, font) <= max_w:
                cur = trial
                continue
            if cur:
                out.append(cur)
            while len(word) > 1 and text_width(word, size, font) > max_w:  # hard-break
                fits = range(len(word) - 1, 0, -1)
                k = next((i for i in fits if text_width(word[:i], size, font) <= max_w), 1)
                out.append(word[:k])
                word = word[k:]
            cur = word
        out.append(cur)
    return out


def _n(v: float) -> str:
    return f"{v:.2f}".rstrip("0").rstrip(".") or "0"


def _lit(s: str) -> str:
    """PDF literal string body: cp1252 bytes (as latin-1 text) with `\\ ( )` escaped."""
    body = s.translate({9: 32, 10: 32, 13: 32}).encode("cp1252", "replace").decode("latin-1")
    return body.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _rgb(c: Color, op: str) -> str:
    return f"{_n(c[0])} {_n(c[1])} {_n(c[2])} {op}"


def _wrap_row(cells: list[str], widths: list[float], size: float, font: str) -> list[list[str]]:
    return [wrap_text(c, w - 8, size, font) for c, w in zip(cells, widths, strict=True)]


def _row_h(lines: list[list[str]], size: float) -> float:
    return max(len(c) for c in lines) * size * 1.3 + 6


class PdfDoc:
    """Pages of drawing operations plus a flowing layout cursor `y` (points from the top)."""

    def __init__(self, title: str, running_header: str) -> None:
        self.title = title
        self.running_header = running_header
        self._pages: list[list[str]] = []
        self._ops: list[str] = []
        self.new_page()

    def remaining(self) -> float:
        return _BOTTOM - self.y

    def new_page(self) -> None:
        self._ops = []
        self._pages.append(self._ops)
        self.y = MARGIN

    def ensure(self, height: float) -> bool:
        """Start a new page when less than `height` is left; True if it did."""
        if self.remaining() >= height:
            return False
        self.new_page()
        return True

    def save(self) -> None:
        self._ops.append("q")

    def restore(self) -> None:
        self._ops.append("Q")

    def clip_rect(self, x: float, y: float, w: float, h: float) -> None:
        self._ops.append(f"{_n(x)} {_n(PAGE_H - y - h)} {_n(w)} {_n(h)} re W n")

    def _paint(self, path: str, fill: Paint, stroke: Paint, lw: float, eo: bool) -> None:
        if fill is None and stroke is None:
            return
        pre = (_rgb(fill, "rg") + " " if fill else "") + (_rgb(stroke, "RG") if stroke else "")
        op = ("B" if fill and stroke else "f" if fill else "S") + ("*" if eo and fill else "")
        self._ops.append(f"q {pre} {_n(lw)} w {path} {op} Q")

    def rect(
        self, x: float, y: float, w: float, h: float,
        fill: Color | None = None, stroke: Color | None = None, lw: float = 0.5,
    ) -> None:  # fmt: skip
        path = f"{_n(x)} {_n(PAGE_H - y - h)} {_n(w)} {_n(h)} re"
        self._paint(path, fill, stroke, lw, False)

    def line(
        self, x1: float, y1: float, x2: float, y2: float,
        stroke: Color = HAIRLINE, lw: float = 0.5, dashed: bool = False,
    ) -> None:  # fmt: skip
        path = f"{_DASH * dashed}{_n(x1)} {_n(PAGE_H - y1)} m {_n(x2)} {_n(PAGE_H - y2)} l"
        self._paint(path, None, stroke, lw, False)

    def polygon(
        self, rings: list[list[tuple[float, float]]],
        fill: Color | None = None, stroke: Color | None = None,
        lw: float = 0.5, dashed: bool = False,
    ) -> None:  # fmt: skip
        """Closed rings in page coordinates (y from top); even-odd fill so holes stay open."""
        parts = []
        for ring in (r for r in rings if len(r) >= 3):
            pts = [f"{_n(px)} {_n(PAGE_H - py)}" for px, py in ring]
            parts.append(f"{pts[0]} m " + " ".join(f"{p} l" for p in pts[1:]) + " h")
        if parts:
            self._paint(_DASH * dashed + " ".join(parts), fill, stroke, lw, True)

    def text(
        self, x: float, y: float, s: str, size: float = 9.0, font: str = "F1",
        color: Color = INK, align: str = "left",
    ) -> None:  # fmt: skip
        """Draw one line with its baseline `y` points from the top; align left|center|right."""
        if align != "left":
            x -= text_width(s, size, font) / (2 if align == "center" else 1)
        self._ops.append(
            f"BT /{font} {_n(size)} Tf {_rgb(color, 'rg')} {_n(x)} {_n(PAGE_H - y)} Td"
            f" ({_lit(s)}) Tj ET"
        )

    def _lines(
        self, x: float, lines: list[str], size: float, font: str = "F1", color: Color = INK
    ) -> None:
        """Draw `lines` from the cursor down, one line height apart (no cursor move)."""
        for i, ln in enumerate(lines):
            self.text(x, self.y + size + i * size * 1.35, ln, size, font, color)

    def paragraph(
        self, s: str, size: float = 9.0, font: str = "F1", color: Color = INK,
        indent: float = 0.0, space_after: float = 4.0,
    ) -> None:  # fmt: skip
        for ln in wrap_text(s, CONTENT_W - indent, size, font):
            self.ensure(size * 1.35)
            self._lines(MARGIN + indent, [ln], size, font, color)
            self.y += size * 1.35
        self.y += space_after

    def section_heading(self, eyebrow: str, title: str) -> None:
        self.ensure(64)
        self.text(MARGIN, self.y + 13.5, eyebrow.upper(), 7.5, "F2", MUTED)
        self.text(MARGIN, self.y + 31, title, 15, "F2", INK)
        self.y += 39
        self.line(MARGIN, self.y, MARGIN + CONTENT_W, self.y, HAIRLINE, 0.75)
        self.y += 9

    def sub_heading(self, title: str) -> None:
        self.ensure(34)
        self.text(MARGIN, self.y + 15.5, title, 10.5, "F2", INK)
        self.y += 22

    def kv_list(self, rows: list[tuple[str, str]], label_w: float = 165.0) -> None:
        for label, value in rows:
            keys = wrap_text(label, label_w - 8, 8.8)
            vals = wrap_text(value, CONTENT_W - label_w, 8.8)
            h = max(len(keys), len(vals)) * 8.8 * 1.35
            self.ensure(h + 3)
            self._lines(MARGIN, keys, 8.8, "F1", INK_2)
            self._lines(MARGIN + label_w, vals, 8.8)
            self.y += h + 3

    def _draw_row(
        self, lines: list[list[str]], widths: list[float], aligns: list[str], size: float,
        font: str, fill: Color | None = None, rule: Color | None = HAIRLINE,
    ) -> None:  # fmt: skip
        h = _row_h(lines, size)
        if fill is not None:
            self.rect(MARGIN, self.y, sum(widths), h, fill=fill)
        x = MARGIN
        for col, w, al in zip(lines, widths, aligns, strict=True):
            tx = {"left": x + 4, "center": x + w / 2, "right": x + w - 4}[al]
            for i, ln in enumerate(col):
                self.text(tx, self.y + 3 + size + i * size * 1.3, ln, size, font, INK, al)
            x += w
        self.y += h
        if rule is not None:
            self.line(MARGIN, self.y, MARGIN + sum(widths), self.y, rule, 0.5)

    def table(
        self, headers: list[str], rows: list[list[str]], widths: list[float], aligns: list[str],
        footer: list[str] | None = None, size: float = 7.8,
    ) -> None:  # fmt: skip
        """Wrapped-cell table; the header repeats after each page break. Rows are never split."""
        head = _wrap_row(headers, widths, size, "F2")
        body = [_wrap_row(r, widths, size, "F1") for r in rows]

        def put(lines: list[list[str]], font: str, fill: Color | None, rule: Color) -> None:
            if self.ensure(_row_h(lines, size)):
                self._draw_row(head, widths, aligns, size, "F2", None, INK_2)
            self._draw_row(lines, widths, aligns, size, font, fill, rule)

        self.ensure(_row_h(head, size) + (_row_h(body[0], size) if body else 0.0))
        self._draw_row(head, widths, aligns, size, "F2", None, INK_2)
        for i, lines in enumerate(body):
            put(lines, "F1", SURFACE_TINT if i % 2 else None, HAIRLINE)
        if footer is not None:
            put(_wrap_row(footer, widths, size, "F2"), "F2", TOTAL_TINT, INK_2)
        self.y += 6

    def finish(self) -> bytes:
        """Serialize to PDF bytes: running header (pages 2+), page footer, Flate-compressed."""
        total = len(self._pages)
        for i, ops in enumerate(self._pages):
            self._ops = ops
            if i > 0:
                self.text(MARGIN, 28, self.running_header, 7.5, "F1", MUTED)
                self.line(MARGIN, 34, MARGIN + CONTENT_W, 34)
            label = f"Page {i + 1} of {total} · precinctmap"
            self.text(PAGE_W - MARGIN, PAGE_H - 26, label, 7.5, "F1", MUTED, "right")
        kids = " ".join(f"{8 + 2 * i} 0 R" for i in range(total))
        info = f"<< /Title ({_lit(self.title)}) /Producer (precinctmap) >>"
        pages = f"<< /Type /Pages /Kids [{kids}] /Count {total} >>"
        texts = ["<< /Type /Catalog /Pages 2 0 R >>", pages, *_FONT_OBJS, info]
        objs = [t.encode("latin-1") for t in texts]
        for i, ops in enumerate(self._pages):
            data = zlib.compress("\n".join(ops).encode("latin-1"))
            media = f"[0 0 {_n(PAGE_W)} {_n(PAGE_H)}]"
            head = f"<< /Type /Page /Parent 2 0 R /MediaBox {media} /Resources {_RES} /Contents "
            objs.append(f"{head}{9 + 2 * i} 0 R >>".encode())
            stream = f"<< /Length {len(data)} /Filter /FlateDecode >>\nstream\n".encode()
            objs.append(stream + data + b"\nendstream")
        return _assemble(objs)


def _assemble(objs: list[bytes]) -> bytes:
    """Objects 1..N in order -> a complete file with exact xref offsets."""
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for num, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{num} 0 obj\n".encode() + body + b"\nendobj\n"
    xref, n = len(out), len(objs) + 1
    out += f"xref\n0 {n}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {n} /Root 1 0 R /Info 7 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)
