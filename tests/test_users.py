import pytest

from app.models import Role

NEW_USER = {"full_name": "Sami Ben Ali", "email": "sami@test.tn", "password": "Password1!", "role": "inspector"}


@pytest.mark.parametrize("role", [Role.inspector, Role.supervisor, Role.hse_manager, Role.viewer])
def test_non_admin_cannot_list_users(client, auth_header, role):
    assert client.get("/users", headers=auth_header(role)).status_code == 403


def test_admin_creates_and_lists_users(client, auth_header):
    h = auth_header(Role.admin)
    r = client.post("/users", headers=h, json=NEW_USER)
    assert r.status_code == 201
    assert r.json()["email"] == "sami@test.tn"
    emails = [u["email"] for u in client.get("/users", headers=h).json()]
    assert "sami@test.tn" in emails


def test_duplicate_email_rejected(client, auth_header):
    h = auth_header(Role.admin)
    client.post("/users", headers=h, json=NEW_USER)
    assert client.post("/users", headers=h, json=NEW_USER).status_code == 409


def test_admin_changes_role_and_deactivates(client, auth_header):
    h = auth_header(Role.admin)
    uid = client.post("/users", headers=h, json=NEW_USER).json()["id"]
    r = client.patch(f"/users/{uid}", headers=h, json={"role": "supervisor", "is_active": False})
    assert r.status_code == 200
    assert r.json()["role"] == "supervisor" and r.json()["is_active"] is False
    r = client.post("/auth/login", json={"email": "sami@test.tn", "password": "Password1!"})
    assert r.status_code == 403


def test_filter_by_role(client, auth_header):
    h = auth_header(Role.admin)
    client.post("/users", headers=h, json=NEW_USER)
    users = client.get("/users?role=inspector", headers=h).json()
    assert users and all(u["role"] == "inspector" for u in users)


def test_short_password_rejected(client, auth_header):
    r = client.post("/users", headers=auth_header(Role.admin), json={**NEW_USER, "password": "short"})
    assert r.status_code == 422
