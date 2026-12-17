import uuid
from datetime import date

from fastapi.testclient import TestClient

from gym_tracker.api import create_app
from gym_tracker.models import Routine
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.workouts import RoutineContent, save_routine


def setup(session, user):
    provision_account(session, user.id, "edicao", "senha apenas de teste")
    variants = [
        get_or_create_variant(session, get_or_create_exercise(session, name, "Bíceps"), "Máquina", "total")
        for name in ("Bíceps", "Rosca Scott", "Rosca concentrada")
    ]
    content = {
        "name": "Ficha original",
        "exercises": [
            {
                "variant_id": str(item.id),
                "rest_seconds": 90,
                "sets": [{"number": number, "weight_kg": 20, "reps": 10} for number in (1, 2, 3)],
            }
            for item in variants[:2]
        ],
    }
    routine = save_routine(session, user.id, uuid.uuid4(), RoutineContent.model_validate(content))
    session.commit()
    return variants, routine, content


def test_session_plan_edits_survive_reload_without_changing_routine_or_completed_set_identity(session, user):
    variants, routine, original = setup(session, user)
    with TestClient(create_app(engine=session.get_bind())) as client:
        token = client.post("/auth/login", json={"login": "edicao", "password": "senha apenas de teste"}).json()[
            "access_token"
        ]
        headers = {"Authorization": f"Bearer {token}"}
        wid = str(uuid.uuid4())
        response = client.post(
            "/workouts",
            headers=headers,
            json={"id": wid, "workout_date": date.today().isoformat(), "routine_id": str(routine.id)},
        )
        assert response.status_code == 200, response.text
        actual = {
            **original,
            "exercises": [
                {**entry, "sets": entry["sets"][:1] if index == 0 else []}
                for index, entry in enumerate(original["exercises"])
            ],
        }
        first = client.put(
            f"/workouts/{wid}",
            headers=headers,
            json={"revision": response.json()["revision"], "content": actual, "planned_content": original},
        )
        assert first.status_code == 200, first.text
        set_id = first.json()["sets"][0]["id"]
        edited = {
            "name": "Treino ajustado",
            "notes": "Só hoje",
            "exercises": [
                {
                    "variant_id": str(variants[2].id),
                    "rest_seconds": 45,
                    "sets": [{"number": 1, "weight_kg": None, "reps": 12}],
                },
                {
                    **original["exercises"][0],
                    "sets": [original["exercises"][0]["sets"][0], original["exercises"][0]["sets"][2]],
                },
            ],
        }
        performed = {
            **edited,
            "exercises": [
                {**edited["exercises"][0], "sets": []},
                {**edited["exercises"][1], "sets": [edited["exercises"][1]["sets"][0]]},
            ],
        }
        saved = client.put(
            f"/workouts/{wid}",
            headers=headers,
            json={"revision": first.json()["revision"], "content": performed, "planned_content": edited},
        )
        assert saved.status_code == 200, saved.text
        reloaded = client.get(f"/workouts/{wid}", headers=headers).json()
        assert reloaded["sets"][0]["id"] == set_id
        assert reloaded["routine_snapshot"]["content"]["name"] == original["name"]
        assert reloaded["routine_snapshot"]["session_content"]["name"] == edited["name"]
        assert [row["number"] for row in reloaded["routine_snapshot"]["session_content"]["exercises"][1]["sets"]] == [
            1,
            3,
        ]
        session.expire_all()
        assert session.get(Routine, routine.id).content["name"] == original["name"]
        assert len(session.get(Routine, routine.id).content["exercises"][0]["sets"]) == 3
        assert (
            client.put(
                f"/workouts/{wid}",
                headers=headers,
                json={"revision": first.json()["revision"], "content": performed, "planned_content": edited},
            ).status_code
            == 409
        )
        invalid = {**performed, "name": "Nome divergente"}
        assert (
            client.put(
                f"/workouts/{wid}",
                headers=headers,
                json={"revision": reloaded["revision"], "content": invalid, "planned_content": edited},
            ).status_code
            == 422
        )
