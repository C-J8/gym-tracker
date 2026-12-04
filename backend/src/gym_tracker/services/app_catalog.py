"""Shared exercise choices. Never rewrites aliases or historical variants."""

import json
from pathlib import Path

from sqlalchemy.orm import Session

from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant


def seed_app_catalog(session: Session) -> int:
    entries = json.loads(Path(__file__).parents[1].joinpath("common_catalog.json").read_text(encoding="utf-8"))
    for entry in entries:
        exercise = get_or_create_exercise(session, entry["name"], entry["group"])
        variant = get_or_create_variant(session, exercise, entry["equipment"], entry["load_basis"])
        if variant.tracking not in ("strength", entry["tracking"]):
            raise ValueError("O tipo de registro do catálogo diverge do exercício existente.")
        variant.tracking = entry["tracking"]
        variant.supports_distance = entry["distance"]
    session.flush()
    return len(entries)
