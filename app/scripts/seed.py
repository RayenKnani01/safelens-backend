"""Crée l'admin et des comptes de démo (un par rôle). Idempotent.

    python -m app.scripts.seed
"""
from sqlalchemy import select

from app.core.config import settings
from app.core.security import hash_password
from app.db.session import SessionLocal
from app.models import Role, Site, User

DEMO_PASSWORD = "Demo@2026"
DEMO_USERS = [
    ("Inspecteur Démo", "inspecteur@safelens.tn", Role.inspector),
    ("Superviseur Démo", "superviseur@safelens.tn", Role.supervisor),
    ("Responsable HSE Démo", "hse@safelens.tn", Role.hse_manager),
    ("Direction Démo", "direction@safelens.tn", Role.viewer),
]


def run() -> None:
    db = SessionLocal()
    try:
        site = db.scalar(select(Site).where(Site.name == "Site Démo"))
        if site is None:
            site = Site(name="Site Démo", location="Tunisie")
            db.add(site)
            db.flush()

        def ensure(name, email, role, password):
            if db.scalar(select(User).where(User.email == email)) is None:
                db.add(User(full_name=name, email=email, role=role, site_id=site.id,
                            password_hash=hash_password(password)))
                print(f"+ {email} ({role.value})")

        ensure(settings.admin_name, settings.admin_email.lower(), Role.admin, settings.admin_password)
        for name, email, role in DEMO_USERS:
            ensure(name, email, role, DEMO_PASSWORD)
        db.commit()
    finally:
        db.close()


if __name__ == "__main__":
    run()
