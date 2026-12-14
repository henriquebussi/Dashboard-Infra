from fastapi.testclient import TestClient

from main import app
from schemas import UserRole
from security import SESSION_COOKIE
from services import accounts
from services.governance import database

SESSION_PATH = "/api/v1/session"
SESSION_HEADERS = {"X-Dashboard-Session": "1"}
ADMIN = {"Authorization": "Bearer test-admin"}
EMAIL = "operator@example.com"
PASSWORD = "senha-de-teste-ç"


def sign_in(client):
    return client.post(SESSION_PATH, json={"email": EMAIL, "password": PASSWORD},
                       headers=SESSION_HEADERS)


def test_cookie_session_uses_current_permissions_and_revokes_on_logout():
    accounts.save_account(EMAIL, UserRole.VIEW_ONLY, PASSWORD, "test")
    client = TestClient(app, base_url="https://testserver")
    assert client.get(SESSION_PATH).status_code == 401
    assert client.post(SESSION_PATH, json={"email": EMAIL, "password": PASSWORD}).status_code == 403

    response = sign_in(client)
    assert response.json() == {"email": EMAIL, "role": "VIEW_ONLY"}
    cookie = response.headers["set-cookie"]
    assert cookie.startswith(SESSION_COOKIE + "=")
    assert all(flag in cookie for flag in ("HttpOnly", "Secure", "SameSite=strict", "Path=/", "Max-Age=28800"))
    assert response.headers["cache-control"] == "no-store"
    assert PASSWORD not in response.text
    token = client.cookies[SESSION_COOKIE]
    assert token not in response.text

    assert client.get(SESSION_PATH).json() == response.json()
    assert client.get("/api/v1/metrics/overview?source=demo").status_code == 200
    assert client.get("/api/v1/accounts").status_code == 403
    assert client.delete(SESSION_PATH).status_code == 403
    assert client.delete(SESSION_PATH, headers=SESSION_HEADERS).status_code == 204
    assert client.get(SESSION_PATH).status_code == 401
    client.cookies.set(SESSION_COOKIE, token)
    assert client.get(SESSION_PATH).status_code == 401


def test_admin_session_rotation_expiry_and_account_change(monkeypatch):
    accounts.save_account(EMAIL, UserRole.INFRA_ADMIN, PASSWORD, "test")
    client = TestClient(app, base_url="https://testserver")
    assert sign_in(client).status_code == 200
    old_token = client.cookies[SESSION_COOKIE]
    assert sign_in(client).status_code == 200
    assert accounts.session_account(old_token) is None
    token = client.cookies[SESSION_COOKIE]
    assert client.get("/api/v1/accounts").status_code == 200

    data = {"email": "reader@example.com", "role": "VIEW_ONLY", "password": "reader-test-password"}
    assert client.post("/api/v1/accounts", json=data).status_code == 403
    assert client.post("/api/v1/accounts", json=data, headers=SESSION_HEADERS).status_code == 201

    assert client.put(f"/api/v1/accounts/{EMAIL}", headers=ADMIN,
                      json={"email": EMAIL, "role": "INFRA_ADMIN", "password": "rotated-password"}).status_code == 200
    assert client.get(SESSION_PATH).status_code == 401
    assert accounts.session_account(token) is None
    assert sign_in(client).status_code == 401
    assert client.post(SESSION_PATH, headers=SESSION_HEADERS, json={
        "email": EMAIL, "password": "rotated-password",
    }).status_code == 200
    clock = accounts.time.time()
    monkeypatch.setattr(accounts.time, "time", lambda: clock + accounts.SESSION_TTL)
    assert client.get(SESSION_PATH).status_code == 401


def test_legacy_migration_disables_public_password_even_after_rename(monkeypatch):
    with database() as db:
        db.execute("""CREATE TABLE accounts (
            email TEXT PRIMARY KEY, role TEXT NOT NULL, salt BLOB NOT NULL,
            password_hash BLOB NOT NULL, password_iterations INTEGER NOT NULL
        )""")
        db.execute("CREATE TABLE account_migrations (name TEXT PRIMARY KEY)")
        db.execute("INSERT INTO account_migrations VALUES ('default_accounts')")
        for email, password in (("renamed@example.com", "123"), (EMAIL, PASSWORD)):
            db.execute("INSERT INTO accounts VALUES (?, ?, ?, ?, ?)", (
                email, UserRole.INFRA_ADMIN, b"test-salt", accounts.password_hash(password, b"test-salt", 1), 1,
            ))
    accounts.initialize_accounts()
    accounts.initialize_accounts()
    with database() as db:
        assert dict(db.execute("SELECT email, disabled FROM accounts")) == {
            "renamed@example.com": 1, EMAIL: 0,
        }
    client = TestClient(app, base_url="https://testserver")
    assert sign_in(client).status_code == 200
    assert client.get("/api/v1/session", auth=("renamed@example.com", "123")).status_code == 401
    assert client.put(f"/api/v1/accounts/{EMAIL}", headers=ADMIN,
                      json={"email": EMAIL, "role": "VIEW_ONLY"}).status_code == 409
