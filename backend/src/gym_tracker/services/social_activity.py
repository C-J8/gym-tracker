"""Home feed only includes summaries explicitly shared in the viewer's groups."""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from gym_tracker.models import GroupCheckin, GroupMember, TrainingGroup, User, UserPreferences, Workout
from gym_tracker.services.groups import visible_workouts


def activity(session: Session, person: uuid.UUID) -> list[dict]:
    viewer, author = aliased(GroupMember), aliased(GroupMember)
    rows = session.execute(
        select(GroupCheckin, Workout, User, TrainingGroup, UserPreferences)
        .join(Workout, Workout.id == GroupCheckin.workout_id)
        .join(User, User.id == GroupCheckin.user_id)
        .join(TrainingGroup, TrainingGroup.id == GroupCheckin.group_id)
        .outerjoin(UserPreferences, UserPreferences.user_id == User.id)
        .join(viewer, (viewer.group_id == TrainingGroup.id) & (viewer.user_id == person))
        .join(author, (author.group_id == TrainingGroup.id) & (author.user_id == User.id))
        .where(
            viewer.left_at.is_(None), author.left_at.is_(None), TrainingGroup.archived_at.is_(None), visible_workouts()
        )
        .order_by(GroupCheckin.created_at.desc(), GroupCheckin.id)
        .limit(12)
    )
    return [
        {
            "id": post.id,
            "group_id": group.id,
            "group_name": group.name,
            "author": user.display_name,
            "workout_date": workout.workout_date,
            "workout_name": (workout.workout_type or "Treino")
            if prefs is None or prefs.share_workout_name
            else "Treino concluído",
            "note": post.note,
        }
        for post, workout, user, group, prefs in rows
    ]
