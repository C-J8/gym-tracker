"""Prepare only the explicitly named disposable PostgreSQL browser database."""

import os
import re

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, func, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from gym_tracker.models import User
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.app_catalog import seed_app_catalog

database = os.environ["GYM_TRACKER_TEST_DATABASE_URL"]
url = make_url(database)
if (
    url.host not in {"127.0.0.1", "localhost"}
    or url.port != 5435
    or not re.fullmatch(r"gym_browser_\d+_test", url.database or "")
):
    raise RuntimeError("A fixture exige um banco novo no servidor descartável de testes.")
command.upgrade(Config("alembic.ini"), "head")
engine = create_engine(database)
with Session(engine) as session, session.begin():
    if session.scalar(select(func.count()).select_from(User)):
        raise RuntimeError("O banco da fixture já contém pessoas.")
    get_or_create_exercise(session, "Desenvolvimento", "Ombro")
    seed_app_catalog(session)
    get_or_create_variant(session, get_or_create_exercise(session, "Bíceps", "Bíceps"), "Máquina", "total")
    triceps = get_or_create_exercise(session, "Tríceps unilateral", "Tríceps")
    get_or_create_variant(session, triceps, "Cabo", "total")
    for name, login in (("Pessoa de teste", "teste"), ("Outra pessoa", "outro")):
        user = User(display_name=name)
        session.add(user)
        session.flush()
        provision_account(session, user.id, login, "senha apenas para teste")
engine.dispose()
