"""Council district dossier endpoints: catalog, full dossier, Markdown and CSV exports (public)."""

import re
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response

from app.api.deps import Db
from app.api.models_dossier import DistrictDossier, DossierCatalog
from precinctmap.dossier.build import build_dossier, dossier_catalog
from precinctmap.dossier.export import dossier_markdown, dossier_precincts_csv

router = APIRouter(prefix="/api/dossier")

District = Annotated[
    str, Query(description="council district feature_id from /api/dossier/districts")
]
Contests = Annotated[
    str | None,
    Query(description="comma-separated contest_ids; omit for the standard set"),
]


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
