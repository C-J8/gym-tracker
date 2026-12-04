"""Identity guard for disposable PostgreSQL fixtures, before opening a connection."""

from sqlalchemy.engine import make_url


def assert_disposable_database(database_url: str) -> None:
    url = make_url(database_url)
    if not (
        url.get_backend_name() == "postgresql"
        and url.host in {"localhost", "127.0.0.1", "::1"}
        and (url.port or 5432) in {5432, 5435}
        and url.username in {"gym_tracker", "planner_test"}
        and url.database is not None
        and (url.database == "gym_tracker_test" or url.database.startswith("gym_browser_"))
        and url.database.endswith("_test")
        and not url.query
    ):
        raise RuntimeError("Testes exigem o PostgreSQL descartável local, com usuário e banco exclusivos de teste.")
