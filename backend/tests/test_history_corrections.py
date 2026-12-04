import hashlib
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from gym_tracker.models import Import, ParseResult, ParseReview, ParseRun, RawMessage, User, Workout, WorkoutSet
from gym_tracker.schemas import WorkoutExtraction
from gym_tracker.services.history_corrections import correct_imported_date, merge_imported_sessions
from gym_tracker.services.imported_workouts import activate_result, materialize_extraction
from gym_tracker.services.whatsapp_import import _preserved_result
from gym_tracker.services.workouts import Conflict, NotFound


def imported(session, user, day, name, group):
    identity = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
    record = Import(user_id=user.id, source_filename="synthetic.txt", source_sha256=identity, parser_version="test")
    run = ParseRun(import_record=record, parser_version="test")
    raw = RawMessage(
        first_import=record,
        user_id=user.id,
        source_index=1,
        sent_at=datetime.combine(day, datetime.min.time(), UTC),
        sender_raw="Pessoa de teste",
        sender_normalized="pessoa",
        raw_content=name,
        content_sha256=identity,
        normalized_content_sha256=identity,
        identity_sha256=identity,
    )
    payload = WorkoutExtraction.model_validate(
        {
            "workout_date": str(day),
            "workout_type": name,
            "exercises": [
                {
                    "raw_name": name,
                    "canonical_name": name,
                    "muscle_group": group,
                    "equipment": "Máquina",
                    "load_basis": "total",
                    "sets": [{"weight_kg": 30, "reps": 10}],
                }
            ],
        }
    )
    result = ParseResult(parse_run=run, raw_message=raw, status="accepted", payload=payload.model_dump(mode="json"))
    session.add(result)
    session.flush()
    materialize_extraction(session, user.id, raw, result, payload, "test")
    activate_result(session, result)
    return result.sets[0].workout, result


@pytest.mark.parametrize("legacy", [False, True])
def test_complementary_messages_merge_without_losing_sets_or_provenance_and_survive_reprocessing(session, user, legacy):
    main, first = imported(session, user, date(2025, 10, 22), "Extensora", "Pernas")
    extra, second = imported(session, user, date(2025, 10, 22), "Abdominal", "Abdômen")
    if legacy:
        first.payload = second.payload = None
    before = {
        (row.id, row.parse_result_id, row.raw_message_id, row.weight_kg, row.reps) for row in [*main.sets, *extra.sets]
    }
    merge_imported_sessions(session, user.id, main.id, extra.id)
    session.expire_all()
    merged = session.get(Workout, main.id)
    assert {(row.id, row.parse_result_id, row.raw_message_id, row.weight_kg, row.reps) for row in merged.sets} == before
    assert not session.get(Workout, extra.id).sets
    assert session.scalar(select(func.count()).select_from(WorkoutSet)) == 2
    assert session.scalar(select(func.count()).select_from(RawMessage)) == 2
    for result in (first, second):
        assert _preserved_result(session, result.raw_message_id, reprocess_existing=True).id == result.id
    merge_imported_sessions(session, user.id, main.id, extra.id)
    assert session.scalar(select(func.count()).select_from(ParseReview)) == 2


@pytest.mark.parametrize("legacy", [False, True])
def test_date_correction_preserves_message_timestamp_and_set_identity(session, user, legacy):
    workout, result = imported(session, user, date(2026, 3, 18), "Extensora", "Pernas")
    if legacy:
        result.payload = None
    original_time, set_id = result.raw_message.sent_at, workout.sets[0].id
    correct_imported_date(session, user.id, workout.id, date(2026, 3, 19))
    assert workout.workout_date == date(2026, 3, 19)
    assert result.payload["workout_date"] == "2026-03-19"
    assert Decimal(result.payload["exercises"][0]["sets"][0]["weight_kg"]) == Decimal("30")
    assert result.raw_message.sent_at == original_time
    assert workout.sets[0].id == set_id
    assert _preserved_result(session, result.raw_message_id, reprocess_existing=True).id == result.id
    correct_imported_date(session, user.id, workout.id, date(2026, 3, 19))
    assert session.scalar(select(func.count()).select_from(ParseReview)) == 1


def test_merge_refuses_other_owners_dates_and_overlapping_exercises(session, user):
    main, _ = imported(session, user, date(2025, 10, 22), "Extensora", "Pernas")
    repeat, _ = imported(session, user, date(2025, 10, 22), "Extensora", "Pernas")
    later, _ = imported(session, user, date(2025, 10, 24), "Abdominal", "Abdômen")
    other = User(display_name="Outra pessoa")
    session.add(other)
    session.flush()
    with pytest.raises(NotFound):
        merge_imported_sessions(session, other.id, main.id, repeat.id)
    with pytest.raises(Conflict, match="mesmo dia"):
        merge_imported_sessions(session, user.id, main.id, later.id)
    with pytest.raises(Conflict, match="repetem"):
        merge_imported_sessions(session, user.id, main.id, repeat.id)
    assert len(main.sets) == len(repeat.sets) == len(later.sets) == 1
