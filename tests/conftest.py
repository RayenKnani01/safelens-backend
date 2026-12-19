import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import models  # noqa: F401
from app.core.security import hash_password
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.models import Role, User

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSession = sessionmaker(bind=engine, autoflush=False)

PASSWORD = "Secret@123"


@pytest.fixture()
def db():
    Base.metadata.create_all(engine)
    session = TestingSession()
    yield session
    session.close()
    Base.metadata.drop_all(engine)


@pytest.fixture()
def client(db):
    def override():
        yield db

    app.dependency_overrides[get_db] = override
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


@pytest.fixture()
def make_user(db):
    def _make(role: Role = Role.inspector, email: str | None = None, active: bool = True) -> User:
        user = User(full_name=f"Test {role.value}", email=email or f"{role.value}@test.tn",
                    password_hash=hash_password(PASSWORD), role=role, is_active=active)
        db.add(user)
        db.commit()
        return user

    return _make


@pytest.fixture()
def auth_header(client, make_user):
    def _header(role: Role = Role.inspector) -> dict:
        user = make_user(role)
        r = client.post("/auth/login", json={"email": user.email, "password": PASSWORD})
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    return _header
