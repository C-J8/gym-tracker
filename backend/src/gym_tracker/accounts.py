"""Local administrative account setup. Passwords never appear in arguments/logs."""

import argparse
from getpass import getpass
from uuid import UUID

from sqlalchemy import create_engine, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from gym_tracker.config import get_settings
from gym_tracker.models import LoginAccount
from gym_tracker.services.accounts import provision_account, reset_password


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user-id", type=UUID)
    parser.add_argument("--login")
    parser.add_argument(
        "--reset-password", action="store_true", help="redefine a senha de uma conta existente neste computador"
    )
    args = parser.parse_args()
    if not args.reset_password and (not args.user_id or not args.login):
        parser.error("Para criar um acesso, informe --user-id e --login.")
    if args.reset_password and args.user_id:
        parser.error("Para recuperar o acesso, selecione a conta pelo login.")
    settings = get_settings()
    engine = create_engine(
        settings.database_url,
        connect_args={"connect_timeout": 5} if settings.database_url.startswith("postgresql") else {},
    )
    try:
        user_id = args.user_id
        if args.reset_password:
            with Session(engine) as session:
                names = list(session.scalars(select(LoginAccount.login).order_by(LoginAccount.login)))
                if not names:
                    parser.error("Nenhuma conta foi criada. Abra o app para criar seu primeiro acesso.")
                name = args.login or (names[0] if len(names) == 1 else input("Login da conta: "))
                account = session.scalar(select(LoginAccount).where(LoginAccount.login == name.strip().casefold()))
                if account is None:
                    parser.error("Login não encontrado neste banco.")
                user_id = account.user_id
                print(f"Conta: {account.login}")
                print("A redefinição encerra os acessos antigos. Seu histórico e suas fichas serão preservados.")
        password = getpass("Nova senha (mínimo 8 caracteres): ")
        if password != getpass("Repita a senha: "):
            parser.error("As senhas não coincidem. Nenhuma alteração foi feita.")
        with Session(engine) as session, session.begin():
            if args.reset_password:
                reset_password(session, user_id, password)
            else:
                provision_account(session, user_id, args.login, password)
        print(
            "Senha redefinida. Entre no app com a nova senha."
            if args.reset_password
            else "Acesso criado para a pessoa existente. O histórico foi preservado."
        )
    except (EOFError, KeyboardInterrupt):
        parser.exit(1, "\nOperação cancelada.\n")
    except SQLAlchemyError:
        parser.exit(1, "Não foi possível acessar o banco. Abra o app ou o Docker e tente novamente.\n")
    except ValueError as error:
        parser.error(str(error))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
