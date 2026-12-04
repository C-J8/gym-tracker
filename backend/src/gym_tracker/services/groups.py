"""Private groups and explicit sharing, without granting access to workouts."""

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from gym_tracker.models import (
    EventParticipant,
    GroupCheckin,
    GroupMember,
    ParseResult,
    TrainingEvent,
    TrainingGroup,
    User,
    UserPreferences,
    Workout,
    WorkoutSet,
)
from gym_tracker.services.workouts import Conflict, NotFound, _check_revision


class Forbidden(Exception):
    pass


def group_for_member(session: Session, person: uuid.UUID, group_id: uuid.UUID) -> TrainingGroup:
    # Every social write also locks this row: membership, invitations and posts
    # stay consistent across different members' per-user transaction locks.
    group = session.scalar(select(TrainingGroup).where(TrainingGroup.id == group_id).with_for_update())
    member = session.get(GroupMember, (group_id, person))
    if group is None or group.archived_at or member is None or member.left_at:
        raise NotFound("Grupo não encontrado.")
    return group


def require_admin(group: TrainingGroup, person: uuid.UUID) -> None:
    if group.owner_id != person:
        raise Forbidden("Só quem criou o grupo pode fazer isso.")


def summary(session: Session, group: TrainingGroup, person: uuid.UUID) -> dict:
    count = session.scalar(
        select(func.count())
        .select_from(GroupMember)
        .where(GroupMember.group_id == group.id, GroupMember.left_at.is_(None))
    )
    return {
        "id": group.id,
        "name": group.name,
        "description": group.description,
        "revision": group.revision,
        "is_admin": group.owner_id == person,
        "member_count": count,
    }


def list_groups(session: Session, person: uuid.UUID) -> list[dict]:
    rows = session.scalars(
        select(TrainingGroup)
        .join(GroupMember)
        .where(GroupMember.user_id == person, GroupMember.left_at.is_(None), TrainingGroup.archived_at.is_(None))
        .order_by(TrainingGroup.created_at, TrainingGroup.id)
    )
    return [summary(session, group, person) for group in rows]


def create_group(session: Session, person: uuid.UUID, group_id: uuid.UUID, name: str, description: str | None) -> dict:
    name, description = name.strip(), description.strip() if description else None
    if not name:
        raise ValueError("Dê um nome ao grupo.")
    group = session.get(TrainingGroup, group_id)
    if group:
        group = group_for_member(session, person, group_id)
        require_admin(group, person)
        if group.name != name or group.description != (description or None):
            raise Conflict("Este grupo já foi criado com outros dados.")
    else:
        group = TrainingGroup(id=group_id, owner_id=person, name=name, description=description or None)
        session.add(group)
        session.flush()
        session.add(GroupMember(group_id=group_id, user_id=person))
        session.flush()
    return summary(session, group, person)


def invite(session: Session, person: uuid.UUID, group_id: uuid.UUID) -> dict:
    group = group_for_member(session, person, group_id)
    require_admin(group, person)
    code = secrets.token_urlsafe(24)
    group.invite_hash = hashlib.sha256(code.encode()).hexdigest()
    group.invite_expires_at = datetime.now(UTC) + timedelta(days=7)
    session.flush()
    return {"code": code, "expires_at": group.invite_expires_at}


def join_group(session: Session, person: uuid.UUID, code: str) -> dict:
    code = code.strip()
    group = session.scalar(
        select(TrainingGroup)
        .where(
            TrainingGroup.invite_hash == hashlib.sha256(code.encode()).hexdigest(),
            TrainingGroup.archived_at.is_(None),
            TrainingGroup.invite_expires_at > datetime.now(UTC),
        )
        .with_for_update()
    )
    if group is None:
        raise NotFound("Convite inválido ou expirado. Peça um novo convite.")
    member = session.get(GroupMember, (group.id, person))
    if member is None:
        session.add(GroupMember(group_id=group.id, user_id=person))
    elif member.left_at:
        member.left_at, member.joined_at = None, datetime.now(UTC)
    session.flush()
    return summary(session, group, person)


def visible_workouts():
    active_import = (
        select(WorkoutSet.id)
        .join(ParseResult)
        .where(WorkoutSet.workout_id == Workout.id, ParseResult.is_active.is_(True))
        .correlate(Workout)
        .exists()
    )
    return (
        (Workout.status == "completed")
        & Workout.deleted_at.is_(None)
        & (
            (Workout.source == "app")
            | active_import
            | Workout.routine_snapshot["history_edit"]["edited"].as_boolean().is_(True)
        )
    )


def checkin(session: Session, person: uuid.UUID, group_id: uuid.UUID, workout_id: uuid.UUID, note: str | None) -> dict:
    group_for_member(session, person, group_id)
    workout = session.scalar(
        select(Workout).where(Workout.id == workout_id, Workout.user_id == person, visible_workouts())
    )
    if workout is None:
        raise NotFound("Escolha um treino seu já concluído e salvo no histórico.")
    note = note.strip() if note else None
    note = note or None
    row = session.scalar(
        select(GroupCheckin).where(GroupCheckin.group_id == group_id, GroupCheckin.workout_id == workout_id)
    )
    if row is not None:
        if row.note != note:
            raise Conflict(
                "Este treino já tem check-in neste grupo. Remova o check-in antes de publicar outra mensagem."
            )
    else:
        row = GroupCheckin(group_id=group_id, user_id=person, workout_id=workout_id, note=note)
        session.add(row)
        session.flush()
    return {"id": row.id}


def remove_checkin(session: Session, person: uuid.UUID, group_id: uuid.UUID, checkin_id: uuid.UUID) -> None:
    group = group_for_member(session, person, group_id)
    row = session.scalar(select(GroupCheckin).where(GroupCheckin.id == checkin_id, GroupCheckin.group_id == group_id))
    if row:
        if row.user_id != person and group.owner_id != person:
            raise Forbidden("Você só pode remover seus próprios check-ins.")
        session.delete(row)
        session.flush()


def leave_group(session: Session, person: uuid.UUID, group_id: uuid.UUID) -> None:
    group = group_for_member(session, person, group_id)
    if group.owner_id == person:
        raise Conflict("Quem criou o grupo pode encerrá-lo, mas não sair deixando-o sem responsável.")
    session.get(GroupMember, (group_id, person)).left_at = datetime.now(UTC)
    session.execute(
        update(EventParticipant)
        .where(
            EventParticipant.user_id == person,
            EventParticipant.event_id.in_(select(TrainingEvent.id).where(TrainingEvent.group_id == group_id)),
        )
        .values(left_at=datetime.now(UTC))
    )
    session.execute(delete(GroupCheckin).where(GroupCheckin.group_id == group_id, GroupCheckin.user_id == person))
    session.flush()


def archive_group(session: Session, person: uuid.UUID, group_id: uuid.UUID, revision: int) -> None:
    group = group_for_member(session, person, group_id)
    require_admin(group, person)
    _check_revision(group, revision)
    group.archived_at, group.invite_hash = datetime.now(UTC), None
    group.revision += 1
    session.flush()


def group_detail(session: Session, person: uuid.UUID, group_id: uuid.UUID) -> dict:
    group = group_for_member(session, person, group_id)
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    start = today - timedelta(days=today.weekday())
    end = start + timedelta(days=7)
    counts = dict(
        session.execute(
            select(GroupCheckin.user_id, func.count(func.distinct(Workout.workout_date)))
            .join(Workout)
            .where(
                GroupCheckin.group_id == group_id,
                visible_workouts(),
                Workout.workout_date >= start,
                Workout.workout_date < end,
            )
            .group_by(GroupCheckin.user_id)
        ).all()
    )
    members = [
        {
            "id": user.id,
            "display_name": user.display_name,
            "is_admin": user.id == group.owner_id,
            "weekly_days": counts.get(user.id, 0),
        }
        for user in session.scalars(
            select(User)
            .join(GroupMember)
            .where(GroupMember.group_id == group_id, GroupMember.left_at.is_(None))
            .order_by(GroupMember.joined_at, User.id)
        )
    ]
    posts = session.execute(
        select(GroupCheckin, Workout, User, UserPreferences)
        .join(Workout, Workout.id == GroupCheckin.workout_id)
        .join(User, User.id == GroupCheckin.user_id)
        .outerjoin(UserPreferences, UserPreferences.user_id == User.id)
        .join(
            GroupMember, (GroupMember.group_id == GroupCheckin.group_id) & (GroupMember.user_id == GroupCheckin.user_id)
        )
        .where(GroupCheckin.group_id == group_id, GroupMember.left_at.is_(None), visible_workouts())
        .order_by(GroupCheckin.created_at.desc(), GroupCheckin.id)
        .limit(50)
    )
    # Deliberately no sets, loads, routine IDs, private notes, login or invite hash.
    return {
        **summary(session, group, person),
        "week_start": start,
        "week_end": end - timedelta(days=1),
        "members": members,
        "checkins": [
            {
                "id": post.id,
                "author": {"id": user.id, "display_name": user.display_name},
                "workout_name": (workout.workout_type or "Treino")
                if prefs is None or prefs.share_workout_name
                else "Treino concluído",
                "workout_date": workout.workout_date,
                "note": post.note,
                "can_remove": person in (post.user_id, group.owner_id),
                "created_at": post.created_at,
            }
            for post, workout, user, prefs in posts
        ],
    }
