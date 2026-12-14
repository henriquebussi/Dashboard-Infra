from fastapi.testclient import TestClient

from main import app
from schemas import UserRole
from services.accounts import save_account


def test_administrator_manages_sqlite_accounts():
    client = TestClient(app)
    path = "/api/v1/accounts"
    admin = ("local-admin@example.com", "example-admin-password")
    viewer = ("local-viewer@example.com", "example-viewer-password")
    save_account(admin[0], UserRole.INFRA_ADMIN, admin[1], "test")
    save_account(viewer[0], UserRole.VIEW_ONLY, viewer[1], "test")
    data = {"email": "new@example.com", "role": "VIEW_ONLY", "password": "testing-123"}

    assert client.get(path, auth=viewer).status_code == 403
    assert client.post(path, json=data, auth=viewer).status_code == 403
    created = client.post(path, json=data, auth=admin)
    assert created.status_code == 201
    assert created.json() == {"email": data["email"], "role": "VIEW_ONLY"}
    assert client.get("/api/v1/session", auth=(data["email"], data["password"])).status_code == 200
    assert client.put(path + "/" + admin[0], json={"email": admin[0], "role": "VIEW_ONLY"},
                      auth=admin).status_code == 409

    edited = {"email": "updated@example.com", "role": "INFRA_ADMIN"}
    assert client.put(path + "/new@example.com", json=edited, auth=admin).status_code == 200
    assert client.get("/api/v1/session", auth=(edited["email"], data["password"])).json()["role"] == "INFRA_ADMIN"
    assert client.get("/api/v1/session", auth=(data["email"], data["password"])).status_code == 401
    assert data["password"] not in client.get("/api/v1/audit-logs", auth=admin).text
