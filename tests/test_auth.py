from app.models import Role
from tests.conftest import PASSWORD


def test_login_ok_returns_token(client, make_user):
    make_user(Role.inspector, email="ali@test.tn")
    r = client.post("/auth/login", json={"email": "ALI@test.tn", "password": PASSWORD})
    assert r.status_code == 200
    body = r.json()
    assert body["token_type"] == "bearer" and body["access_token"]


def test_login_wrong_password(client, make_user):
    make_user(email="ali@test.tn")
    r = client.post("/auth/login", json={"email": "ali@test.tn", "password": "nope"})
    assert r.status_code == 401


def test_login_unknown_email(client):
    r = client.post("/auth/login", json={"email": "ghost@test.tn", "password": PASSWORD})
    assert r.status_code == 401


def test_login_inactive_user(client, make_user):
    make_user(email="off@test.tn", active=False)
    r = client.post("/auth/login", json={"email": "off@test.tn", "password": PASSWORD})
    assert r.status_code == 403


def test_oauth2_form_token(client, make_user):
    make_user(email="ali@test.tn")
    r = client.post("/auth/token", data={"username": "ali@test.tn", "password": PASSWORD})
    assert r.status_code == 200


def test_me_requires_token(client):
    assert client.get("/auth/me").status_code == 401


def test_me_rejects_bad_token(client):
    r = client.get("/auth/me", headers={"Authorization": "Bearer not-a-jwt"})
    assert r.status_code == 401


def test_me_returns_profile(client, auth_header):
    r = client.get("/auth/me", headers=auth_header(Role.supervisor))
    assert r.status_code == 200
    assert r.json()["role"] == "supervisor"
    assert "password_hash" not in r.json()


def test_change_password(client, auth_header):
    h = auth_header(Role.inspector)
    r = client.post("/auth/me/password", headers=h,
                    json={"current_password": PASSWORD, "new_password": "NewPass@2026"})
    assert r.status_code == 204
    r = client.post("/auth/login", json={"email": "inspector@test.tn", "password": "NewPass@2026"})
    assert r.status_code == 200
