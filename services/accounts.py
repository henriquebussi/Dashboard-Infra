"""SQLite accounts and one-time provisioning for local dashboard access."""

import hashlib
import hmac
import secrets
import time

from schemas import UserRole
from services.governance import database

DEFAULT_ACCOUNTS = (
    ("viewer@dashboard", UserRole.VIEW_ONLY),
    ("admin@dashboard", UserRole.INFRA_ADMIN),
)
PASSWORD_ITERATIONS = 600_000
MIN_PASSWORD_LENGTH = 3
LEGACY_DEMO_PASSWORD = "123"
SESSION_TTL = 8 * 60 * 60


def password_hash(password: str, salt: bytes, iterations: int) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)


def initialize_accounts() -> None:
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            CREATE TABLE IF NOT EXISTS accounts (
                email TEXT PRIMARY KEY,
                role TEXT NOT NULL,
                salt BLOB NOT NULL,
                password_hash BLOB NOT NULL,
                password_iterations INTEGER NOT NULL,
                disabled INTEGER NOT NULL DEFAULT 0
            )
        """)
        db.execute("CREATE TABLE IF NOT EXISTS account_migrations (name TEXT PRIMARY KEY)")
        db.execute("""CREATE TABLE IF NOT EXISTS account_sessions (
            digest BLOB PRIMARY KEY, email TEXT NOT NULL, expires_at INTEGER NOT NULL
        )""")
        db.execute("CREATE INDEX IF NOT EXISTS account_sessions_email ON account_sessions(email)")
        if not db.execute("SELECT 1 FROM account_migrations WHERE name = 'disable_demo_password'").fetchone():
            if "disabled" not in {column[1] for column in db.execute("PRAGMA table_info(accounts)")}:
                db.execute("ALTER TABLE accounts ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0")
            for email, salt, expected, iterations in db.execute(
                "SELECT email, salt, password_hash, password_iterations FROM accounts"
            ).fetchall():
                if hmac.compare_digest(password_hash(LEGACY_DEMO_PASSWORD, salt, iterations), expected):
                    db.execute("UPDATE accounts SET disabled=1 WHERE email=?", (email,))
            db.execute("INSERT INTO account_migrations VALUES ('disable_demo_password')")


def initialize_if_needed() -> None:
    with database() as db:
        initialized = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'account_sessions'"
        ).fetchone()
    if not initialized:
        initialize_accounts()


def credentials_for(email: str, password: str) -> tuple[UserRole, bytes] | None:
    if password == LEGACY_DEMO_PASSWORD or not MIN_PASSWORD_LENGTH <= len(password) <= 256:
        return None
    initialize_if_needed()
    with database() as db:
        row = db.execute(
            "SELECT role, salt, password_hash, password_iterations FROM accounts WHERE email=? AND disabled=0",
            (email,),
        ).fetchone()
    if row is None:
        return None
    role, salt, expected, iterations = row
    if hmac.compare_digest(password_hash(password, salt, iterations), expected):
        return UserRole(role), expected
    return None


def authenticate_account(email: str, password: str) -> UserRole | None:
    credentials = credentials_for(email, password)
    return credentials[0] if credentials else None


def session_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def start_session(email: str, password: str, previous_token: str | None) -> tuple[str, UserRole] | None:
    credentials = credentials_for(email, password)
    if credentials is None:
        return None
    role, expected = credentials
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    with database() as db:
        created = db.execute("""INSERT INTO account_sessions (digest, email, expires_at)
            SELECT ?, email, ? FROM accounts WHERE email=? AND password_hash=? AND role=? AND disabled=0""",
            (session_digest(token), now + SESSION_TTL, email, expected, role))
        if not created.rowcount:
            return None
        db.execute("DELETE FROM account_sessions WHERE expires_at<=?", (now,))
        if previous_token:
            db.execute("DELETE FROM account_sessions WHERE digest=?", (session_digest(previous_token),))
    return token, role


def session_account(token: str) -> tuple[str, UserRole] | None:
    initialize_if_needed()
    with database() as db:
        row = db.execute("""SELECT a.email, a.role FROM account_sessions AS s
            JOIN accounts AS a ON a.email=s.email
            WHERE s.digest=? AND s.expires_at>? AND a.disabled=0""",
            (session_digest(token), int(time.time()))).fetchone()
    return (row[0], UserRole(row[1])) if row else None


def end_session(token: str) -> None:
    initialize_if_needed()
    with database() as db:
        db.execute("DELETE FROM account_sessions WHERE digest=?", (session_digest(token),))


def list_accounts():
    initialize_accounts()
    with database() as db:
        return [{"email": email, "role": role} for email, role in
                db.execute("SELECT email, role FROM accounts ORDER BY email")]


def save_account(email, role, password, actor, original=None):
    from schemas import AuditActionType, AuditLogEntry

    initialize_accounts()
    if password is not None:
        salt = secrets.token_bytes(16)
        credentials = (salt, password_hash(password, salt, PASSWORD_ITERATIONS), PASSWORD_ITERATIONS)
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        previous = None
        if original is not None:
            row = db.execute("SELECT role, salt, password_hash, password_iterations, disabled FROM accounts WHERE email=?",
                             (original,)).fetchone()
            if row is None:
                raise LookupError("Usuário não encontrado")
            previous = {"email": original, "role": row[0]}
            if row[0] == UserRole.INFRA_ADMIN and not row[4] and role != UserRole.INFRA_ADMIN:
                count = db.execute("SELECT COUNT(*) FROM accounts WHERE role=? AND disabled=0", (UserRole.INFRA_ADMIN,)).fetchone()[0]
                if count == 1:
                    raise ValueError("Mantenha pelo menos um administrador")
            if password is None:
                credentials = row[1:4]
        elif password is None:
            raise ValueError("Informe uma senha para o novo usuário")
        if email != original and db.execute("SELECT 1 FROM accounts WHERE email=?", (email,)).fetchone():
            raise ValueError("Este e-mail já está cadastrado")
        if original is None:
            db.execute("INSERT INTO accounts (email, role, salt, password_hash, password_iterations) VALUES (?, ?, ?, ?, ?)",
                       (email, role.value, *credentials))
        else:
            db.execute("UPDATE accounts SET email=?, role=?, salt=?, password_hash=?, password_iterations=?, disabled=? WHERE email=?",
                       (email, role.value, *credentials, row[4] if password is None else 0, original))
            if email != original or role != row[0] or password is not None:
                db.execute("DELETE FROM account_sessions WHERE email=?", (original,))
        result = {"email": email, "role": role.value}
        entry = AuditLogEntry(user_id=actor, action_type=AuditActionType.CONFIG_CHANGE,
                              targeted_metric=f"account.{original or email}", previous_value=previous,
                              new_value={**result, "password_changed": password is not None})
        db.execute("INSERT INTO audit VALUES (?)", (entry.model_dump_json(),))
        return result
