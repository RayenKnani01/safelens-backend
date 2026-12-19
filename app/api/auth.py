from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import select

from app.api.deps import CurrentUser, DbSession
from app.core.config import settings
from app.core.security import create_access_token, hash_password, verify_password
from app.models import User
from app.schemas.auth import LoginIn, TokenOut
from app.schemas.user import PasswordChange, UserOut

router = APIRouter(prefix="/auth", tags=["auth"])


def _authenticate(db, email: str, password: str) -> TokenOut:
    user = db.scalar(select(User).where(User.email == email.lower()))
    if user is None or not verify_password(password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Email ou mot de passe incorrect")
    if not user.is_active:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Compte désactivé")
    token = create_access_token(user.id, user.role.value)
    return TokenOut(access_token=token, expires_in=settings.jwt_expire_minutes * 60)


@router.post("/login", response_model=TokenOut)
def login(body: LoginIn, db: DbSession):
    """Connexion JSON (mobile et web)."""
    return _authenticate(db, body.email, body.password)


@router.post("/token", response_model=TokenOut, include_in_schema=True)
def token(form: Annotated[OAuth2PasswordRequestForm, Depends()], db: DbSession):
    """Connexion formulaire OAuth2 (bouton Authorize de /docs). username = email."""
    return _authenticate(db, form.username, form.password)


@router.get("/me", response_model=UserOut)
def me(user: CurrentUser):
    return user


@router.post("/me/password", status_code=204)
def change_password(body: PasswordChange, user: CurrentUser, db: DbSession):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Mot de passe actuel incorrect")
    user.password_hash = hash_password(body.new_password)
    db.commit()
