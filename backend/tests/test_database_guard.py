import pytest

from gym_tracker.test_database import assert_disposable_database


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://gym_tracker:example@127.0.0.1:5432/gym_tracker_test",
        "postgresql+psycopg://planner_test:example@127.0.0.1:5435/gym_browser_123_test",
    ],
)
def test_accepts_known_disposable_targets(url):
    assert_disposable_database(url)


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://postgres:example@cloud.example:5432/gym_tracker_test",
        "postgresql://postgres:example@127.0.0.1:5432/gym_tracker_test",
        "postgresql://gym_tracker:example@127.0.0.1:5434/gym_tracker_test",
        "postgresql://gym_tracker:example@127.0.0.1:5432/personal_test",
        "postgresql://gym_tracker:example@127.0.0.1:5432/gym_tracker_test?host=cloud.example",
    ],
)
def test_rejects_personal_or_remote_targets_before_connecting(url):
    with pytest.raises(RuntimeError, match="descartável"):
        assert_disposable_database(url)
