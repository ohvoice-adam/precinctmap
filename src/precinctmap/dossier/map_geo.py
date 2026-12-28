"""Geometry for one council district's printable map: the district, its precincts and wards.

Two views of the same data. `district_map_geojson` serves a simplified EPSG:4326 payload for the
web client; `district_map_shapes` returns shapely geometry in EPSG:3735 (Ohio South, US feet) so
the PDF map can draw an exact scale bar. Both use the latest boundary sets (see `context.py`),
not an election date. A layer whose set is not loaded comes back empty rather than failing.
"""

import json
from typing import Any

import duckdb
import geopandas as gpd
import shapely

from precinctmap.dossier.context import district_precincts, latest_boundary_set
from precinctmap.registry.store import BoundaryError, read_features
from precinctmap.serve.results import NotFoundError

WEB_CRS = 4326
PRINT_CRS = 3735  # Ohio South, US survey feet (1 mi = 5280 ft)
SIMPLIFY_DEGREES = 0.00003  # ~3 m, as the app's geometry endpoint
GRID_DEGREES = 1e-6  # ~0.1 m coordinate rounding


def _read(con: duckdb.DuckDBPyConnection, set_id: str | None) -> gpd.GeoDataFrame | None:
    """Features of a set, or None when the set is missing or has no features."""
    if set_id is None:
        return None
    try:
        return read_features(con, set_id)
    except BoundaryError:
        return None


def _council(con: duckdb.DuckDBPyConnection, district_id: str) -> tuple[gpd.GeoDataFrame, str, str]:
    """(all council features, council set id, district name). NotFoundError if absent."""
    set_id = latest_boundary_set(con, "council_district")
    council = _read(con, set_id)
    if set_id is None or council is None:
        raise NotFoundError("no council district boundary set is loaded")
    match = council[council["feature_id"] == district_id]
    if match.empty:
        raise NotFoundError(f"unknown council district {district_id!r}")
    return council, set_id, str(match.iloc[0]["name"])


def _web_geoms(gdf: gpd.GeoDataFrame) -> list[Any]:
    """Geometries in EPSG:4326, simplified (~3 m) and snapped to a 1e-6 degree grid."""
    geoms = shapely.simplify(
        gdf.to_crs(WEB_CRS).geometry.values, SIMPLIFY_DEGREES, preserve_topology=True
    )
    return list(shapely.set_precision(geoms, GRID_DEGREES))


def _feature(props: dict[str, Any], geom: Any) -> dict[str, Any]:
    return {
        "type": "Feature",
        "properties": props,
        "geometry": json.loads(shapely.to_geojson(geom)),
    }


def _collection(features: list[dict[str, Any]]) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": features}


def _layer(gdf: gpd.GeoDataFrame | None, keep: set[str] | None = None) -> list[dict[str, Any]]:
    """Plain id/name features of `gdf` (all, or only ids in `keep`); empty geometry dropped."""
    if gdf is None:
        return []
    if keep is not None:
        gdf = gdf[gdf["feature_id"].isin(keep)]
    return [
        _feature({"feature_id": str(fid), "name": str(name)}, geom)
        for fid, name, geom in zip(gdf["feature_id"], gdf["name"], _web_geoms(gdf), strict=True)
        if not geom.is_empty
    ]


def _precinct_rows(
    con: duckdb.DuckDBPyConnection, district_id: str, council_set: str
) -> tuple[list[dict[str, Any]], gpd.GeoDataFrame | None]:
    """The district's crosswalk rows and the precinct features they point at."""
    precinct_set = latest_boundary_set(con, "precinct")
    rows = district_precincts(con, district_id, precinct_set, council_set)
    precincts = _read(con, precinct_set)
    if precincts is not None:
        precincts = precincts[precincts["feature_id"].isin({r["precinct"] for r in rows})]
    return rows, precincts


def _precinct_features(
    rows: list[dict[str, Any]], precincts: gpd.GeoDataFrame | None
) -> list[dict[str, Any]]:
    if precincts is None:
        return []
    info = {r["precinct"]: r for r in rows}
    out = []
    for fid, geom in zip(precincts["feature_id"], _web_geoms(precincts), strict=True):
        r = info[str(fid)]
        props = {
            "feature_id": str(fid),
            "name": str(fid),
            "ward_id": r["ward_id"],
            "ward_name": r["ward_name"],
            "split_share": round(r["split_share"], 4),
            "method": r["method"],
            "weight_basis": r["weight_basis"],
        }
        if not geom.is_empty:
            out.append(_feature(props, geom))
    return out


def _ward_features(
    con: duckdb.DuckDBPyConnection, rows: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Wards holding any of the district's precincts, with how many of each are inside."""
    wards = _read(con, latest_boundary_set(con, "ward"))
    if wards is None:
        return []
    inside: dict[str, int] = {}
    total: dict[str, int] = {}
    for r in rows:
        if r["ward_id"] is not None:
            inside[r["ward_id"]] = inside.get(r["ward_id"], 0) + 1
            total[r["ward_id"]] = r["ward_total_precincts"]
    wards = wards[wards["feature_id"].isin(set(inside))]
    return [
        _feature(
            {
                "feature_id": str(fid),
                "name": str(name),
                "precincts_in_district": inside[str(fid)],
                "total_precincts_in_ward": total[str(fid)],
                "partial_in_district": inside[str(fid)] < total[str(fid)],
            },
            geom,
        )
        for fid, name, geom in zip(
            wards["feature_id"], wards["name"], _web_geoms(wards), strict=True
        )
        if not geom.is_empty
    ]


def district_map_geojson(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any]:
    """Simplified EPSG:4326 layers for the web map of one council district.

    Uses the latest council, precinct, ward and county sets. Raises `NotFoundError` when no
    council set is loaded or `district_id` is not in it. `bounds` is the district's bbox as
    [minx, miny, maxx, maxy] in degrees.
    """
    council, council_set, name = _council(con, district_id)
    rows, precincts = _precinct_rows(con, district_id, council_set)
    own = _layer(council, {district_id})
    if not own:
        raise NotFoundError(f"council district {district_id!r} has no geometry")
    bounds = [
        float(v) for v in shapely.bounds(shapely.from_geojson(json.dumps(own[0]["geometry"])))
    ]
    return {
        "district_id": district_id,
        "district_name": name,
        "bounds": bounds,
        "district": own[0],
        "other_districts": _collection(_layer(council, set(council["feature_id"]) - {district_id})),
        "precincts": _collection(_precinct_features(rows, precincts)),
        "wards": _collection(_ward_features(con, rows)),
        "county": _collection(_layer(_read(con, latest_boundary_set(con, "county")))),
    }


def _print_geoms(gdf: gpd.GeoDataFrame) -> list[Any]:
    """Geometries in EPSG:3735 (feet), unsimplified."""
    return list(gdf.to_crs(PRINT_CRS).geometry.values)


def district_map_shapes(con: duckdb.DuckDBPyConnection, district_id: str) -> dict[str, Any]:
    """Shapely geometry in EPSG:3735 (US feet) for the printed map.

    Same sets as `district_map_geojson`. `precincts` entries are (name, split_share, method,
    geometry); `other_geoms` are (feature_id, geometry) of the other council districts;
    `county_geom` is the county outline union, or None. Raises `NotFoundError` like the GeoJSON.
    """
    council, council_set, name = _council(con, district_id)
    rows, precincts = _precinct_rows(con, district_id, council_set)
    ids = list(council["feature_id"])
    geoms = _print_geoms(council)
    own = geoms[ids.index(district_id)]
    info = {r["precinct"]: r for r in rows}
    pairs = []
    if precincts is not None:
        for fid, geom in zip(precincts["feature_id"], _print_geoms(precincts), strict=True):
            r = info[str(fid)]
            pairs.append((str(fid), float(r["split_share"]), str(r["method"]), geom))
    county = _read(con, latest_boundary_set(con, "county"))
    return {
        "district_id": district_id,
        "district_name": name,
        "district_geom": own,
        "other_geoms": [(str(i), g) for i, g in zip(ids, geoms, strict=True) if i != district_id],
        "precincts": pairs,
        "county_geom": None if county is None else county.to_crs(PRINT_CRS).union_all(),
    }
