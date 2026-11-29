"""JWT verification (SPEC §4). Login lives in the main backend; chat only verifies tokens locally.

Assumption until the backend confirms (SPEC §11.1): asymmetric signature (EdDSA or RS256) with a
PEM public key or a JWKS URL; `exp`, `iss`, `aud` and `sub` are required; `sub` is users.id.
A dev mode (HS256 + shared secret) exists for local work and is refused unless ENV=dev.

Never log the token itself.
"""
from __future__ import annotations

import uuid
from typing import Protocol

import jwt
from fastapi import HTTPException, Request

from see_chat.config import Settings


class AuthError(Exception):
    pass


class Authenticator(Protocol):
    def authenticate(self, token: str) -> uuid.UUID: ...


def _sub_to_uuid(claims: dict) -> uuid.UUID:
    try:
        return uuid.UUID(str(claims["sub"]))
    except (KeyError, ValueError) as exc:
        raise AuthError("invalid sub") from exc


class JwtAuthenticator:
    """Production verifier: asymmetric key (PEM) or JWKS."""

    def __init__(
        self,
        *,
        algorithms: list[str],
        issuer: str,
        audience: str,
        public_key: str | None = None,
        jwks_url: str | None = None,
        leeway_s: int = 30,
    ) -> None:
        if not (public_key or jwks_url):
            raise ValueError("JwtAuthenticator needs public_key or jwks_url")
        if any(a.upper().startswith("HS") for a in algorithms):
            raise ValueError("symmetric algorithms are not allowed in prod mode")
        self._algorithms = algorithms
        self._issuer = issuer
        self._audience = audience
        self._key = public_key.replace("\\n", "\n") if public_key else None
        self._jwks = jwt.PyJWKClient(jwks_url, cache_keys=True) if jwks_url else None
        self._leeway = leeway_s

    def authenticate(self, token: str) -> uuid.UUID:
        try:
            key = self._jwks.get_signing_key_from_jwt(token).key if self._jwks else self._key
            claims = jwt.decode(
                token,
                key,
                algorithms=self._algorithms,
                issuer=self._issuer,
                audience=self._audience,
                leeway=self._leeway,
                options={"require": ["exp", "iss", "aud", "sub"]},
            )
        except jwt.PyJWTError as exc:
            raise AuthError(type(exc).__name__) from None
        return _sub_to_uuid(claims)


class DevJwtAuthenticator:
    """Local development only: HS256 with a shared secret. Still checks exp and sub."""

    def __init__(self, secret: str, *, issuer: str | None = None, audience: str | None = None):
        self._secret = secret
        self._issuer = issuer
        self._audience = audience

    def authenticate(self, token: str) -> uuid.UUID:
        try:
            claims = jwt.decode(
                token,
                self._secret,
                algorithms=["HS256"],
                issuer=self._issuer,
                audience=self._audience,
                options={"require": ["exp", "sub"], "verify_aud": self._audience is not None},
            )
        except jwt.PyJWTError as exc:
            raise AuthError(type(exc).__name__) from None
        return _sub_to_uuid(claims)

    def mint(self, user_id: uuid.UUID, ttl_s: int = 3600) -> str:
        """Helper for local testing."""
        import time

        claims: dict = {"sub": str(user_id), "exp": int(time.time()) + ttl_s}
        if self._issuer:
            claims["iss"] = self._issuer
        if self._audience:
            claims["aud"] = self._audience
        return jwt.encode(claims, self._secret, algorithm="HS256")


def build_authenticator(settings: Settings) -> Authenticator:
    if settings.jwt_mode == "dev":
        assert settings.jwt_dev_secret  # enforced by Settings
        return DevJwtAuthenticator(
            settings.jwt_dev_secret, issuer=settings.jwt_issuer, audience=settings.jwt_audience
        )
    return JwtAuthenticator(
        algorithms=settings.jwt_algorithms,
        issuer=settings.jwt_issuer or "",
        audience=settings.jwt_audience or "",
        public_key=settings.jwt_public_key,
        jwks_url=settings.jwt_jwks_url,
        leeway_s=settings.jwt_leeway_s,
    )


def current_user(request: Request) -> uuid.UUID:
    """FastAPI dependency: `Authorization: Bearer <jwt>` -> users.id, else 401."""
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "missing bearer token", headers={"WWW-Authenticate": "Bearer"})
    try:
        return request.app.state.authenticator.authenticate(token.strip())
    except AuthError:
        raise HTTPException(
            401, "invalid token", headers={"WWW-Authenticate": "Bearer"}
        ) from None
