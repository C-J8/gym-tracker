"""Observed strength records per exact exercise, equipment, location and load basis."""

import uuid

from sqlalchemy import or_, select
from sqlalchemy.orm import Session, selectinload

from gym_tracker.models import ExerciseVariant, ParseResult, Workout, WorkoutSet
from gym_tracker.services.groups import visible_workouts
from gym_tracker.services.normalization import normalize_catalog_key


def records(session: Session, person: uuid.UUID) -> list[dict]:
    rows = session.scalars(
        select(WorkoutSet)
        .join(Workout)
        .outerjoin(ParseResult)
        .options(selectinload(WorkoutSet.exercise_variant).selectinload(ExerciseVariant.exercise))
        .where(
            Workout.user_id == person,
            visible_workouts(),
            or_(WorkoutSet.parse_result_id.is_(None), ParseResult.is_active.is_(True)),
        )
    )
    grouped = {}
    for row in rows:
        variant = row.exercise_variant
        if variant.tracking != "strength":
            continue
        machine_curl = (
            normalize_catalog_key(variant.exercise.canonical_name) in {"biceps", "biceps maquina"}
            and normalize_catalog_key(variant.equipment) == "maquina"
        )
        equipment = (
            "Cabo/polia"
            if variant.exercise.canonical_name == "Tríceps unilateral" and variant.equipment in ("Cabo", "Cabo/polia")
            else variant.equipment
        )
        key = (
            "biceps-maquina" if machine_curl else variant.exercise_id,
            equipment,
            variant.gym_or_location,
            variant.load_basis,
        )
        entry = grouped.setdefault(
            key,
            {
                "variant_id": variant.id,
                "exercise": "Bíceps máquina" if machine_curl else variant.exercise.canonical_name,
                "muscle_group": variant.exercise.muscle_group,
                "equipment": equipment,
                "location": variant.gym_or_location,
                "load_basis": variant.load_basis,
                "rows": [],
            },
        )
        entry["rows"].append(row)
    result = []
    for entry in grouped.values():
        sets = entry.pop("rows")

        def actual(row):
            workout = session.get(Workout, row.workout_id)
            return {
                "weight_kg": str(row.weight_kg),
                "reps": row.reps,
                "day": workout.workout_date,
                "workout_id": workout.id,
            }

        best_load = max(sets, key=lambda row: (row.weight_kg, row.reps, str(row.id)))
        best_reps = max(sets, key=lambda row: (row.reps, row.weight_kg, str(row.id)))
        result.append({**entry, "best_load": actual(best_load), "best_reps": actual(best_reps)})
    return sorted(
        result,
        key=lambda row: (row["muscle_group"], row["exercise"], row["equipment"], row["location"], row["load_basis"]),
    )
