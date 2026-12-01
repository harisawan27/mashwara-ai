import os
import uuid
import logging
import jwt
import bcrypt
from datetime import datetime, timedelta
from passlib.context import CryptContext
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

from database import get_db
from models import User

logger = logging.getLogger("boardroom_ai.auth")

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
# Auto error is False so we can support optional authentication for Guest mode
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="auth/login", auto_error=False)

SECRET_KEY = os.getenv("JWT_SECRET_KEY", "default-mashwara-jwt-secret-key-change-in-prod")
ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
MIN_ACCESS_TOKEN_EXPIRE_MINUTES = 30 * 24 * 60
# Keep sign-in sessions persistent for at least 30 days. Operators may extend
# the lifetime, but a lower environment value must not silently shorten it.
def access_token_expiry_minutes(configured: str | None) -> int:
    configured_minutes = int(configured) if configured is not None else MIN_ACCESS_TOKEN_EXPIRE_MINUTES
    return max(MIN_ACCESS_TOKEN_EXPIRE_MINUTES, configured_minutes)

ACCESS_TOKEN_EXPIRE_MINUTES = access_token_expiry_minutes(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES"))

def verify_password(plain_password: str, hashed_password: str | None) -> bool:
    """Verify password with direct bcrypt check and pwd_context fallback.
    Returns False immediately if hashed_password is None or empty.
    """
    if not hashed_password or not isinstance(hashed_password, str) or not hashed_password.strip():
        return False
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8")[:72], hashed_password.encode("utf-8"))
    except Exception:
        try:
            return pwd_context.verify(plain_password[:72], hashed_password)
        except Exception:
            return False

def get_password_hash(password: str) -> str:
    """Hash password using native bcrypt."""
    pwd_bytes = password.encode("utf-8")[:72]
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(pwd_bytes, salt).decode("utf-8")

def create_access_token(data: dict, expires_delta: timedelta | None = None) -> str:
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.utcnow() + expires_delta
    else:
        expire = datetime.utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

async def get_optional_current_user(
    token: str | None = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db)
) -> User | None:
    """
    Optional authentication dependency.
    - If Authorization header is absent -> returns None (Guest mode)
    - If valid local Mashwara AI JWT is supplied -> returns authenticated User
    - If token is supplied but invalid or expired -> raises 401 error
    """
    if not token:
        return None

    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id = payload.get("sub")
    except jwt.PyJWTError:
        raise credentials_exception

    if user_id:
        result = await db.execute(select(User).filter(User.id == user_id))
        user = result.scalars().first()
        if user:
            return user

    raise credentials_exception

async def get_current_user(
    user: User | None = Depends(get_optional_current_user)
) -> User:
    """
    Strict authentication dependency.
    Raises 401 if user is not authenticated.
    """
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user
