"""Own profile and explicit preferences; no account credentials are exposed."""

import uuid

from sqlalchemy.orm import Session

from gym_tracker.models import User, UserPreferences
from gym_tracker.services.workouts import Conflict


def values(session: Session, owner: uuid.UUID) -> dict:
    prefs = session.get(UserPreferences, owner)
    return {
        "profile_revision": prefs.revision if prefs else 0,
        "weekly_goal": prefs.weekly_goal if prefs else 3,
        "share_workout_name": prefs.share_workout_name if prefs else True,
    }


def save(
    session: Session, owner: uuid.UUID, revision: int, name: str, weekly_goal: int, share_workout_name: bool
) -> None:
    name = name.strip()
    if not name:
        raise ValueError("Informe seu nome.")
    prefs = session.get(UserPreferences, owner)
    if revision != (prefs.revision if prefs else 0):
        raise Conflict("Seu perfil mudou em outro aparelho. Carregue o perfil atual antes de salvar.")
    if prefs is None:
        prefs = UserPreferences(user_id=owner)
        session.add(prefs)
    else:
        prefs.revision += 1
    prefs.weekly_goal, prefs.share_workout_name = weekly_goal, share_workout_name
    session.get(User, owner).display_name = name
    session.flush()
