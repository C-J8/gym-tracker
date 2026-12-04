"""Prepare the local app after the operator has made a database backup."""

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from gym_tracker.config import get_settings
from gym_tracker.services.app_catalog import seed_app_catalog


def main() -> None:
    command.upgrade(Config("alembic.ini"), "head")
    engine = create_engine(get_settings().database_url, pool_pre_ping=True)
    with Session(engine) as session, session.begin():
        count = seed_app_catalog(session)
    engine.dispose()
    print(f"App preparado: {count} opções no catálogo comum.")


if __name__ == "__main__":
    main()
