"""Council district dossier endpoints: catalog, dossier, map, Markdown, CSV and PDF exports."""

import re
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel

from app.api.deps import Db
from app.api.models_dossier import DistrictDossier, DossierCatalog
from precinctmap.dossier.build import build_dossier, dossier_catalog
from precinctmap.dossier.export import dossier_markdown, dossier_precincts_csv
from precinctmap.dossier.map_geo import district_map_geojson
from precinctmap.dossier.pdf import dossier_pdf

router = APIRouter(prefix="/api/dossier")

District = Annotated[
    str, Query(description="council district feature_id from /api/dossier/districts")
]
Contests = Annotated[
    str | None,
    Query(description="comma-separated contest_ids; omit for the standard set"),
]


class PdfExportRequest(BaseModel):
    """Hand-typed notes the client keeps in the browser (`ManualNotes`), merged into the PDF."""

    manual: dict[str, Any] | None = None


def _contest_ids(contests: str | None) -> list[str] | None:
    """Comma-separated ids, trimmed, empties dropped; None when none remain."""
    ids = [c.strip() for c in (contests or "").split(",") if c.strip()]
    return ids or None


def _safe_id(district: str) -> str:
    """District id reduced to filename- and header-safe characters."""
    return re.sub(r"[^A-Za-z0-9_-]+", "-", district).strip("-") or "district"


def _attachment(district: str, suffix: str) -> dict[str, str]:
    name = f"columbus-district-{_safe_id(district)}-{suffix}"
    return {"Content-Disposition": f'attachment; filename="{name}"'}


@router.get("/districts", response_model=DossierCatalog)
def get_districts(db: Db) -> dict[str, Any]:
    return dossier_catalog(db)


@router.get("", response_model=DistrictDossier)
def get_dossier(db: Db, district: District, contests: Contests = None) -> dict[str, Any]:
    return build_dossier(db, district, _contest_ids(contests))


@router.get("/export.md")
def get_dossier_markdown(db: Db, district: District, contests: Contests = None) -> Response:
    text = dossier_markdown(build_dossier(db, district, _contest_ids(contests)))
    return Response(text, media_type="text/markdown", headers=_attachment(district, "dossier.md"))


@router.get("/export.csv")
def get_dossier_csv(db: Db, district: District, contests: Contests = None) -> Response:
    text = dossier_precincts_csv(build_dossier(db, district, _contest_ids(contests)))
    return Response(text, media_type="text/csv", headers=_attachment(district, "precincts.csv"))


@router.get("/map")
def get_dossier_map(db: Db, district: District) -> dict[str, Any]:
    return district_map_geojson(db, district)


def _pdf(pdf_bytes: bytes, district: str) -> Response:
    return Response(
        pdf_bytes, media_type="application/pdf", headers=_attachment(district, "dossier.pdf")
    )


@router.get("/export.pdf")
def get_dossier_pdf(db: Db, district: District, contests: Contests = None) -> Response:
    return _pdf(dossier_pdf(db, district, _contest_ids(contests), None), district)


@router.post("/export.pdf")
def post_dossier_pdf(
    db: Db, district: District, contests: Contests = None, body: PdfExportRequest | None = None
) -> Response:
    manual = body.manual if body else None
    return _pdf(dossier_pdf(db, district, _contest_ids(contests), manual), district)
