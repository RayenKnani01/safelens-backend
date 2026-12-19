from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select

from app.api.deps import DbSession, require_roles
from app.core.security import hash_password
from app.models import Role, User
from app.schemas.user import UserCreate, UserOut, UserUpdate

router = APIRouter(
    prefix="/users",
    tags=["users"],
    dependencies=[Depends(require_roles(Role.admin))],
)


@router.get("", response_model=list[UserOut])
def list_users(db: DbSession, role: Role | None = None):
    q = select(User).order_by(User.id)
    if role:
        q = q.where(User.role == role)
    return db.scalars(q).all()


@router.post("", response_model=UserOut, status_code=201)
def create_user(body: UserCreate, db: DbSession):
    email = body.email.lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Cet email existe déjà")
    user = User(
        full_name=body.full_name,
        email=email,
        password_hash=hash_password(body.password),
        role=body.role,
        site_id=body.site_id,
        language=body.language,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


@router.patch("/{user_id}", response_model=UserOut)
def update_user(user_id: int, body: UserUpdate, db: DbSession):
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Utilisateur introuvable")
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    db.commit()
    db.refresh(user)
    return user
