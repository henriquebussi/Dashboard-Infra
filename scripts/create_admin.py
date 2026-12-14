"""Provision a dashboard administrator from a trusted terminal."""

import argparse
from getpass import getpass
from pathlib import Path

from dotenv import load_dotenv
from email_validator import EmailNotValidError, validate_email

from schemas import UserRole
from services.accounts import LEGACY_DEMO_PASSWORD, MIN_PASSWORD_LENGTH, save_account


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("email")
    args = parser.parse_args()
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
    try:
        email = validate_email(args.email.strip().lower(), check_deliverability=False).normalized
    except EmailNotValidError:
        parser.error("Informe um e-mail válido.")

    password = getpass("Senha do administrador: ")
    if not MIN_PASSWORD_LENGTH <= len(password) <= 256:
        parser.error(f"Use uma senha de {MIN_PASSWORD_LENGTH} a 256 caracteres.")
    if password == LEGACY_DEMO_PASSWORD:
        parser.error("A antiga senha de demonstração não é permitida.")
    if password != getpass("Confirme a senha: "):
        parser.error("As senhas não coincidem.")

    try:
        save_account(email, UserRole.INFRA_ADMIN, password, "cli:create_admin")
    except ValueError as exc:
        parser.error(str(exc))
    print(f"Conta administrativa criada para {email}.")


if __name__ == "__main__":
    main()
