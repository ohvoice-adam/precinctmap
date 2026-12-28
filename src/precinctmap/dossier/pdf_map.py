"""Vector district map for the dossier PDF: one framed card, drawn from EPSG:3735 shapes.

The main map shows the district, its precincts (exact or split) and the neighbouring districts on
a true-scale projection (US feet, so the scale bar is exact); a small Franklin County locator sits
beside it. `shapes` is the dict from `map_geo.district_map_shapes`. Page y runs top-down.
"""

from collections.abc import Iterator
from typing import Any

from precinctmap.dossier.pdf_canvas import (
    CONTENT_W,
    HAIRLINE,
    INK,
    INK_2,
    MARGIN,
    Color,
    PdfDoc,
    text_width,
)

FEET_PER_MILE = 5280.0
_PAD = 0.12  # padding on each side of the district's bounds, as a share of its span
_EXACT_SHARE = 0.9999
_LEGEND_H = 18.0
_LABEL_SIZE = 5.8
_WHITE: Color = (1.0, 1.0, 1.0)
_PAPER: Color = (0.985, 0.985, 0.98)
_OTHER_FILL: Color = (0.945, 0.945, 0.935)
_OTHER_LINE: Color = (0.82, 0.82, 0.80)
_EXACT_FILL: Color = (0.90, 0.92, 0.94)
_EXACT_LINE: Color = (0.62, 0.65, 0.69)
_SPLIT_FILL: Color = (0.91, 0.88, 0.81)
_SPLIT_LINE: Color = (0.37, 0.37, 0.36)
Box = tuple[float, float, float, float]  # x, y, width, height in page points


def _polygons(geom: Any) -> Iterator[Any]:
    """The Polygon parts of any shapely geometry (Multi* and collections are unpacked)."""
    if geom is None or geom.is_empty:
        return
    if geom.geom_type == "Polygon":
        yield geom
    elif hasattr(geom, "geoms"):
        for part in geom.geoms:
            yield from _polygons(part)


class _Fit:
    """Equal-aspect projection of EPSG:3735 feet into a page box, y flipped for top-down."""

    def __init__(self, bounds: tuple[float, float, float, float], box: Box, pad: float) -> None:
        minx, miny, maxx, maxy = bounds
        x, y, w, h = box
        span_x = max(maxx - minx, 1.0) * (1 + 2 * pad)
        span_y = max(maxy - miny, 1.0) * (1 + 2 * pad)
        self.scale = min(w / span_x, h / span_y)  # points per foot
        self.mid_x, self.mid_y = (minx + maxx) / 2, (miny + maxy) / 2
        self.cx, self.cy = x + w / 2, y + h / 2
        half_x, half_y = w / 2 / self.scale, h / 2 / self.scale  # visible feet either side
        self.view = (
            self.mid_x - half_x,
            self.mid_y - half_y,
            self.mid_x + half_x,
            self.mid_y + half_y,
        )

    def pt(self, gx: float, gy: float) -> tuple[float, float]:
        return (
            self.cx + (gx - self.mid_x) * self.scale,
            self.cy - (gy - self.mid_y) * self.scale,
        )

    def sees(self, bounds: tuple[float, float, float, float]) -> bool:
        v = self.view
        return bounds[0] <= v[2] and bounds[2] >= v[0] and bounds[1] <= v[3] and bounds[3] >= v[1]

    def draw(
        self, doc: PdfDoc, geom: Any, fill: Color | None, stroke: Color | None,
        lw: float, dashed: bool = False,
    ) -> None:  # fmt: skip
        """Fill/stroke `geom` (exterior and interior rings), simplified below a third of a point."""
        if geom is None or geom.is_empty or not self.sees(geom.bounds):
            return
        for poly in _polygons(geom.simplify(0.35 / self.scale, preserve_topology=True)):
            rings = [poly.exterior, *poly.interiors]
            doc.polygon([[self.pt(*c) for c in r.coords] for r in rings], fill, stroke, lw, dashed)


def _labels(doc: PdfDoc, fit: _Fit, precincts: list[Any], box: Box) -> None:
    """Short precinct labels (`COLUMBUS 45-A` -> `45-A`), biggest precincts first, no overlaps."""
    bx, by, bw, bh = box
    placed: list[tuple[float, float, float, float]] = []
    for name, _share, _method, geom in sorted(precincts, key=lambda p: -p[3].area):
        label = str(name).rsplit(" ", 1)[-1]
        tw = text_width(label, _LABEL_SIZE)
        px, py = fit.pt(*geom.representative_point().coords[0])
        rect = (
            px - tw / 2 - 1,
            py - _LABEL_SIZE / 2 - 1,
            px + tw / 2 + 1,
            py + _LABEL_SIZE / 2 + 1,
        )
        inside = bx + 2 <= rect[0] and rect[2] <= bx + bw - 2 and by + 2 <= rect[1]
        if not inside or rect[3] > by + bh - 2:
            continue
        if any(
            rect[0] < o[2] and rect[2] > o[0] and rect[1] < o[3] and rect[3] > o[1] for o in placed
        ):
            continue
        placed.append(rect)
        doc.text(px, py + _LABEL_SIZE * 0.35, label, _LABEL_SIZE, "F1", INK_2, "center")


def _scale_bar(doc: PdfDoc, fit: _Fit, box: Box) -> None:
    """Bottom-left bar of 0.25 to 5 true miles, 35-95 pt long, with end and middle ticks."""
    steps = [(mi, mi * FEET_PER_MILE * fit.scale) for mi in (0.25, 0.5, 1, 2, 5)]
    fits = [s for s in steps if 35 <= s[1] <= 95]
    miles, length = fits[-1] if fits else min(steps, key=lambda s: abs(s[1] - 65))
    x, y = box[0] + 10, box[1] + box[3] - 10
    doc.rect(x - 4, y - 16, length + 8, 24, fill=_WHITE)
    doc.line(x, y, x + length, y, INK, 1.0)
    for tx in (x, x + length / 2, x + length):
        doc.line(tx, y - 3, tx, y + 3, INK, 0.8)
    doc.text(x, y - 6, f"{miles:g} mi", 6.5, "F2", INK)


def _north_arrow(doc: PdfDoc, box: Box) -> None:
    x, y = box[0] + box[2] - 14, box[1] + 8
    doc.text(x, y + 6, "N", 7.5, "F2", INK, "center")
    doc.polygon([[(x, y + 9), (x - 3.5, y + 19), (x + 3.5, y + 19)]], fill=INK, stroke=INK, lw=0.4)
    doc.line(x, y + 19, x, y + 26, INK, 0.8)


def _main_map(doc: PdfDoc, shapes: dict[str, Any], box: Box) -> None:
    own = shapes["district_geom"]
    fit = _Fit(own.bounds, box, _PAD)
    doc.rect(*box, fill=_PAPER, stroke=HAIRLINE, lw=0.75)
    doc.save()
    doc.clip_rect(*box)
    for _fid, geom in shapes["other_geoms"]:
        fit.draw(doc, geom, _OTHER_FILL, _OTHER_LINE, 0.4)
    for _name, share, _method, geom in shapes["precincts"]:
        if share >= _EXACT_SHARE:
            fit.draw(doc, geom, _EXACT_FILL, _EXACT_LINE, 0.4)
        else:
            fit.draw(doc, geom, _SPLIT_FILL, _SPLIT_LINE, 0.5, dashed=True)
    fit.draw(doc, own, None, INK, 1.6)
    _labels(doc, fit, shapes["precincts"], box)
    doc.restore()
    _scale_bar(doc, fit, box)
    _north_arrow(doc, box)


def _inset(doc: PdfDoc, shapes: dict[str, Any], box: Box) -> None:
    """Franklin County locator: county outline, other districts light, this district in ink."""
    x, y, w, h = box
    doc.rect(*box, fill=_PAPER, stroke=HAIRLINE, lw=0.75)
    doc.text(x + 6, y + 11, "Franklin County", 7.5, "F2", INK_2)
    doc.text(x + w / 2, y + h - 6, str(shapes["district_name"]), 7.5, "F2", INK, "center")
    area = (x + 6, y + 18, w - 12, h - 18 - 14)
    county = shapes.get("county_geom")
    fit = _Fit((county if county is not None else shapes["district_geom"]).bounds, area, 0.03)
    doc.save()
    doc.clip_rect(*area)
    fit.draw(doc, county, _WHITE, INK_2, 0.7)
    for _fid, geom in shapes["other_geoms"]:
        fit.draw(doc, geom, _OTHER_FILL, _OTHER_LINE, 0.3)
    fit.draw(doc, shapes["district_geom"], INK, INK, 0.4)
    doc.restore()


def _legend(doc: PdfDoc, x: float, y: float) -> None:
    """One strip of swatches along the card's bottom edge; `y` is the text baseline."""
    items = [
        ("Selected district", None, INK, False),
        ("Exact precinct", _EXACT_FILL, _EXACT_LINE, False),
        ("Split precinct (allocated)", _SPLIT_FILL, _SPLIT_LINE, True),
        ("Other districts", _OTHER_FILL, _OTHER_LINE, False),
    ]
    for label, fill, line, dashed in items:
        top = y - 6
        ring = [[(x, top), (x + 12, top), (x + 12, top + 7), (x, top + 7)]]
        doc.polygon(ring, fill, line, 1.4 if fill is None else 0.6, dashed)
        doc.text(x + 16, y, label, 6.8, "F1", INK_2)
        x += 16 + text_width(label, 6.8) + 14


def draw_district_map(doc: PdfDoc, shapes: dict[str, Any], height: float = 215.0) -> None:
    """Framed map card at the cursor: district map (left), county locator (right), legend (below).

    `shapes` holds EPSG:3735 geometry (US feet): `district_geom`, `other_geoms` as (id, geom),
    `precincts` as (name, split_share, method, geom), `county_geom` (or None) and
    `district_name`. Precinct and district sets are the latest loaded, not election-dated.
    """
    doc.ensure(height + 16)
    x, y = MARGIN, doc.y
    doc.rect(x, y, CONTENT_W, height, fill=_WHITE, stroke=HAIRLINE, lw=0.75)
    main_w = 0.65 * CONTENT_W - 8
    box_h = height - 16 - _LEGEND_H
    _main_map(doc, shapes, (x + 8, y + 8, main_w, box_h))
    inset_x = x + 8 + main_w + 10
    _inset(doc, shapes, (inset_x, y + 8, x + CONTENT_W - 8 - inset_x, box_h))
    _legend(doc, x + 8, y + height - 8)
    doc.y = y + height + 12.0
