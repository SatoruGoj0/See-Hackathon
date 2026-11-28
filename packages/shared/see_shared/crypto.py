"""AES-256-GCM helpers matching the schema's columns:
messages.body_encrypted / encryption_iv / encryption_tag (and users.bio_encrypted).
"""
from __future__ import annotations

import base64
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

TAG_LEN = 16


def _key(b64: str | None) -> bytes:
    if not b64:
        raise RuntimeError("ENCRYPTION_KEY is not set")
    key = base64.urlsafe_b64decode(b64)
    if len(key) != 32:
        raise RuntimeError("ENCRYPTION_KEY must decode to 32 bytes")
    return key


def encrypt(plaintext: bytes, key_b64: str | None,
            aad: bytes | None = None) -> tuple[bytes, bytes, bytes]:
    """Return (ciphertext, iv, tag)."""
    iv = os.urandom(12)
    out = AESGCM(_key(key_b64)).encrypt(iv, plaintext, aad)
    return out[:-TAG_LEN], iv, out[-TAG_LEN:]


def decrypt(ciphertext: bytes, iv: bytes, tag: bytes, key_b64: str | None,
            aad: bytes | None = None) -> bytes:
    return AESGCM(_key(key_b64)).decrypt(iv, ciphertext + tag, aad)
