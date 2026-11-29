"""AES-256-GCM for message bodies, matching the schema's columns:
messages.body_encrypted (ciphertext), encryption_iv (12-byte nonce), encryption_tag (16 bytes).

Key rotation is an open decision: the schema has no key-version column, so today every row
is encrypted with the single ENCRYPTION_KEY.
"""
from __future__ import annotations

import base64
import binascii
import os
from dataclasses import dataclass

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

IV_LEN = 12
TAG_LEN = 16


@dataclass(frozen=True, slots=True)
class EncryptedBody:
    ciphertext: bytes
    iv: bytes
    tag: bytes


class MessageCipher:
    def __init__(self, key_b64: str | None) -> None:
        if not key_b64:
            raise ValueError("ENCRYPTION_KEY is not set")
        try:
            key = base64.b64decode(key_b64, validate=True)
        except binascii.Error:
            key = base64.urlsafe_b64decode(key_b64)  # also accept urlsafe alphabet
        if len(key) != 32:
            raise ValueError("ENCRYPTION_KEY must decode to exactly 32 bytes")
        self._aead = AESGCM(key)

    def encrypt(self, plaintext: str, aad: bytes | None = None) -> EncryptedBody:
        """`aad` should bind the ciphertext to its row, e.g. the room_id bytes."""
        iv = os.urandom(IV_LEN)
        out = self._aead.encrypt(iv, plaintext.encode("utf-8"), aad)
        return EncryptedBody(ciphertext=out[:-TAG_LEN], iv=iv, tag=out[-TAG_LEN:])

    def decrypt(self, body: EncryptedBody, aad: bytes | None = None) -> str:
        return self._aead.decrypt(body.iv, body.ciphertext + body.tag, aad).decode("utf-8")
