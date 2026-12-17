"""Disposable, synthetic database for the mobile browser check; never production."""

import sys
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from gym_tracker.models import Base, User
from gym_tracker.repositories.catalog import get_or_create_exercise, get_or_create_variant
from gym_tracker.services.accounts import provision_account
from gym_tracker.services.app_catalog import seed_app_catalog

destination = Path(sys.argv[1]).resolve()
if destination.name != "gym-browser-test.sqlite" or destination.exists():
    raise RuntimeError("Use uma base nova chamada gym-browser-test.sqlite.")
engine = create_engine(f"sqlite:///{destination.as_posix()}")
Base.metadata.create_all(engine)
with Session(engine) as session, session.begin():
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
