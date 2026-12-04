"""Private accounts with password hashing and revocable, expiring sessions."""

import hashlib
import hmac
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from gym_tracker.models import AccessSession, LoginAccount, User

ITERATIONS = 600_000


class Unauthorized(ValueError):
    pass


class PasswordRejected(ValueError):
    """Failed password recheck; persist its counter without ending the session."""


class RegistrationConflict(ValueError):
    pass


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def password_hash(password: str) -> str:
    if not 8 <= len(password) <= 256:
        raise ValueError("Use uma senha de 8 a 256 caracteres.")
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), ITERATIONS).hex()
    return f"pbkdf2_sha256${ITERATIONS}${salt}${digest}"


def _matches(password: str, encoded: str) -> bool:
    algorithm, count, salt, expected = encoded.split("$")
    if algorithm != "pbkdf2_sha256" or len(password) > 256:
        return False
    candidate = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(count)).hex()
    return hmac.compare_digest(candidate, expected)


def _normalize_login(login: str) -> str:
    login = login.strip().casefold()
    if not re.fullmatch(r"[a-z0-9_.@+-]{3,120}", login):
        raise ValueError("Use um login de 3 a 120 letras, números ou _.@+-.")
    return login


def provision_account(session: Session, user_id: uuid.UUID, login: str, password: str) -> LoginAccount:
    """Administrative operation only: a public client cannot claim an existing user."""
    login = _normalize_login(login)
    if session.get(User, user_id) is None:
        raise ValueError("Pessoa não encontrada.")
    if session.get(LoginAccount, user_id) or session.scalar(select(LoginAccount).where(LoginAccount.login == login)):
        raise ValueError("Pessoa ou login já possui acesso.")
    account = LoginAccount(user_id=user_id, login=login, password_hash=password_hash(password))
    session.add(account)
    session.flush()
    return account


def _check_password(session: Session, account: LoginAccount | None, password: str) -> None:
    now = datetime.now(UTC)
    if account is None:
        # Same expensive work for an unknown name; no account enumeration.
        hashlib.pbkdf2_hmac("sha256", password[:256].encode(), b"unknown-account", ITERATIONS)
        raise Unauthorized("Login ou senha inválidos.")
    if account.locked_until and _utc(account.locked_until) > now:
        raise Unauthorized("Login ou senha inválidos.")
    if not _matches(password, account.password_hash):
        account.failed_attempts += 1
        if account.failed_attempts >= 5:
            account.locked_until = now + timedelta(minutes=5)
        session.flush()
        raise Unauthorized("Login ou senha inválidos.")
    account.failed_attempts, account.locked_until = 0, None


def _new_session(session: Session, user_id: uuid.UUID) -> str:
    now = datetime.now(UTC)
    token = secrets.token_urlsafe(32)
    session.add(
        AccessSession(
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
            user_id=user_id,
            expires_at=now + timedelta(hours=24),
        )
    )
    session.flush()
    return token


def login(session: Session, name: str, password: str) -> str:
    account = session.scalar(
        select(LoginAccount).where(LoginAccount.login == name.strip().casefold()).with_for_update()
    )
    _check_password(session, account, password)
    return _new_session(session, account.user_id)


def register_account(session: Session, display_name: str, login: str, password: str) -> str:
    """Create an independent person and access; never attach an existing history."""
    login = _normalize_login(login)
    display_name = display_name.strip()
    if not display_name or len(display_name) > 120:
        raise ValueError("Informe seu nome com até 120 caracteres.")
    if session.scalar(select(LoginAccount.user_id).where(LoginAccount.login == login)):
        raise RegistrationConflict("Este login já está em uso. Escolha outro ou entre na sua conta.")
    encoded = password_hash(password)
    person = User(display_name=display_name)
    session.add(person)
    session.flush()
    session.add(LoginAccount(user_id=person.id, login=login, password_hash=encoded))
    session.flush()
    return _new_session(session, person.id)


def authenticate(session: Session, token: str) -> uuid.UUID:
    if not 20 <= len(token) <= 200:
        raise Unauthorized("Acesso inválido ou expirado.")
    record = session.get(AccessSession, hashlib.sha256(token.encode()).hexdigest())
    if record is None or _utc(record.expires_at) <= datetime.now(UTC):
        raise Unauthorized("Acesso inválido ou expirado.")
    return record.user_id


def logout(session: Session, token: str) -> None:
    session.execute(delete(AccessSession).where(AccessSession.token_hash == hashlib.sha256(token.encode()).hexdigest()))


def reset_password(session: Session, user_id: uuid.UUID, new_password: str) -> None:
    """Local administrator only. No unauthenticated API exposes this operation."""
    account = session.scalar(select(LoginAccount).where(LoginAccount.user_id == user_id).with_for_update())
    if account is None:
        raise ValueError("Esta pessoa ainda não possui acesso.")
    account.password_hash = password_hash(new_password)
    account.failed_attempts, account.locked_until = 0, None
    session.execute(delete(AccessSession).where(AccessSession.user_id == user_id))
    session.flush()


def change_password(session: Session, user_id: uuid.UUID, current_password: str, new_password: str) -> None:
    account = session.scalar(select(LoginAccount).where(LoginAccount.user_id == user_id).with_for_update())
    try:
        _check_password(session, account, current_password)
    except Unauthorized as error:
        raise PasswordRejected(
            "Senha atual inválida ou temporariamente bloqueada. Confira e tente novamente."
        ) from error
    reset_password(session, user_id, new_password)
