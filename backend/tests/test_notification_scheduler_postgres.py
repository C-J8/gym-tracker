"""Validate scheduler SQL with inert cron/net doubles in a disposable database."""

import os
import uuid
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from gym_tracker.models import AccessSession, NotificationSettings, PushSubscription, RestReminder, User, Workout
from gym_tracker.test_database import assert_disposable_database

URL = os.getenv("GYM_TRACKER_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="Requires isolated PostgreSQL")


def test_due_rest_dispatch_and_self_unschedule_without_external_network():
    assert_disposable_database(URL)
    engine = create_engine(URL)
    with engine.connect() as connection:
        assert (
            connection.scalar(text("select count(*) from pg_namespace where nspname in ('cron','net','gym_private')"))
            == 0
        )
        connection.rollback()
        transaction = connection.begin()
        try:
            connection.execute(
                text("""
DO $$ BEGIN
IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
END $$;
CREATE SCHEMA cron;
CREATE TABLE cron.job(jobid bigserial, jobname text unique, schedule text, command text);
CREATE TABLE cron.job_run_details(command text,end_time timestamptz);
CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
INSERT INTO cron.job(jobname,schedule,command) VALUES($1,$2,$3)
ON CONFLICT(jobname) DO UPDATE SET schedule=$2,command=$3 RETURNING jobid
$$;
CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN DELETE FROM cron.job WHERE jobname=$1; RETURN true; END $$;
CREATE SCHEMA net;
CREATE TABLE net.requests(id bigserial,url text,headers jsonb,body jsonb);
CREATE FUNCTION net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
RETURNS bigint LANGUAGE sql AS $$
INSERT INTO net.requests(url,headers,body) VALUES($1,$2,$3) RETURNING id
$$;
""")
            )
            source = (Path(__file__).parents[2] / "deployment/gym/rest-notifications.sql").read_text(encoding="utf-8")
            source = "\n".join(line for line in source.splitlines() if not line.startswith("create extension"))
            connection.execute(text(source))
            with Session(bind=connection) as session:
                person = User(display_name="Synthetic notification test")
                session.add(person)
                session.flush()
                access = AccessSession(
                    token_hash=uuid.uuid4().hex * 2,
                    user_id=person.id,
                    expires_at=datetime.now(UTC) + timedelta(minutes=5),
                )
                workout = Workout(
                    user_id=person.id,
                    workout_date=date.today(),
                    source="app",
                    status="in_progress",
                    content={"name": "Synthetic", "exercises": []},
                )
                device = PushSubscription(
                    user_id=person.id,
                    endpoint="https://fcm.googleapis.com/fcm/send/synthetic",
                    p256dh="synthetic",
                    auth="synthetic",
                )
                session.add_all([access, workout, device])
                session.flush()
                session.add(
                    NotificationSettings(
                        id=1,
                        public_key="public",
                        private_key="synthetic-private",
                        dispatch_secret="synthetic-secret",
                        edge_url="https://example.invalid/worker",
                        ready=True,
                    )
                )
                reminder = RestReminder(
                    user_id=person.id,
                    subscription_id=device.id,
                    session_hash=access.token_hash,
                    workout_id=workout.id,
                    generation=1,
                    rest_until=datetime.now(UTC) + timedelta(seconds=30),
                )
                session.add(reminder)
                session.flush()
                assert session.scalar(text("select count(*) from cron.job where jobname='gym-rest-alerts'")) == 1
                session.execute(text("select gym_private.dispatch_rest_alerts()"))
                assert session.scalar(text("select count(*) from net.requests")) == 0
                reminder.rest_until = session.scalar(text("select now()")) - timedelta(seconds=1)
                session.flush()
                session.execute(text("select gym_private.dispatch_rest_alerts()"))
                sent = session.execute(text("select body,headers from net.requests")).one()
                assert sent.body["ids"] == [str(reminder.id)]
                assert sent.headers["x-gym-notify-key"] == "synthetic-secret"
                reminder.delivered_at = datetime.now(UTC)
                session.flush()
                session.execute(text("select gym_private.dispatch_rest_alerts()"))
                assert session.scalar(text("select count(*) from cron.job")) == 0
        finally:
            transaction.rollback()
    engine.dispose()
