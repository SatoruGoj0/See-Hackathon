"""SQLite persistence layer for users, B2B partners, Spaces, and feedback logs."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from typing import Optional

from app.models import PartnerVenue, SpaceRecord, UserProfile, UserUpsertRequest


class Storage:
    """Thread-safe SQLite repository with automatic schema creation."""

    def __init__(self, db_path: Optional[str] = None) -> None:
        self.db_path = db_path or os.environ.get("SEE_DB_PATH", "see_engine.db")
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            if self.db_path != ":memory:":
                cur.execute("PRAGMA journal_mode=WAL;")
            cur.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    user_id TEXT PRIMARY KEY,
                    city TEXT NOT NULL,
                    intention TEXT NOT NULL,
                    status TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_users_pool
                    ON users (city, intention, status);

                CREATE TABLE IF NOT EXISTS partners (
                    partner_id TEXT PRIMARY KEY,
                    city TEXT NOT NULL,
                    partner_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_partners_city
                    ON partners (city);

                CREATE TABLE IF NOT EXISTS spaces (
                    space_id TEXT PRIMARY KEY,
                    city TEXT NOT NULL,
                    intention TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    payload_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS space_members (
                    space_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    PRIMARY KEY (space_id, user_id)
                );
                CREATE INDEX IF NOT EXISTS idx_space_members_user
                    ON space_members (user_id);

                CREATE TABLE IF NOT EXISTS feedback_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL,
                    space_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    rating_note TEXT,
                    created_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_feedback_user_space
                    ON feedback_events (user_id, space_id, event_type);
                """
            )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ------------------------------------------------------------------
    # Users
    # ------------------------------------------------------------------
    def upsert_user(self, req: UserUpsertRequest) -> UserProfile:
        now = time.time()
        with self._lock:
            existing = self.get_user(req.user_id)
            if existing is not None:
                # Preserve learned state, reliability, spaces_completed, past_coparticipants
                profile = UserProfile(
                    user_id=req.user_id,
                    name=req.name,
                    avatar_url=req.avatar_url,
                    intention=req.intention,
                    status=req.status,
                    city=req.city,
                    district=req.district,
                    languages=req.languages,
                    segment=req.segment,
                    open_to_cultural_mix=req.open_to_cultural_mix,
                    availability_slots=req.availability_slots,
                    interests=req.interests,
                    values=req.values,
                    goals=req.goals,
                    skills_have=req.skills_have,
                    skills_need=req.skills_need,
                    primary_role=req.primary_role,
                    social_style=req.social_style,
                    reliability_score=existing.reliability_score,
                    wait_since_ts=(
                        req.wait_since_ts
                        if req.wait_since_ts is not None
                        else existing.wait_since_ts
                    ),
                    spaces_completed=existing.spaces_completed,
                    axis_weights_override=existing.axis_weights_override,
                    learned_interests=existing.learned_interests,
                    learned_values=existing.learned_values,
                    learned_goals=existing.learned_goals,
                    learned_skills=existing.learned_skills,
                    past_coparticipants=existing.past_coparticipants,
                    blocked_users=(
                        req.blocked_users
                        if req.blocked_users is not None
                        else existing.blocked_users
                    ),
                    last_signal_ts=existing.last_signal_ts,
                )
            else:
                profile = UserProfile(
                    user_id=req.user_id,
                    name=req.name,
                    avatar_url=req.avatar_url,
                    intention=req.intention,
                    status=req.status,
                    city=req.city,
                    district=req.district,
                    languages=req.languages,
                    segment=req.segment,
                    open_to_cultural_mix=req.open_to_cultural_mix,
                    availability_slots=req.availability_slots,
                    interests=req.interests,
                    values=req.values,
                    goals=req.goals,
                    skills_have=req.skills_have,
                    skills_need=req.skills_need,
                    primary_role=req.primary_role,
                    social_style=req.social_style,
                    reliability_score=(
                        req.reliability_score
                        if req.reliability_score is not None
                        else 0.75
                    ),
                    wait_since_ts=(
                        req.wait_since_ts if req.wait_since_ts is not None else now
                    ),
                    spaces_completed=(
                        req.spaces_completed if req.spaces_completed is not None else 0
                    ),
                    axis_weights_override=req.axis_weights_override,
                    learned_interests=req.learned_interests or {},
                    learned_values=req.learned_values or {},
                    learned_goals=req.learned_goals or {},
                    learned_skills=req.learned_skills or {},
                    past_coparticipants=req.past_coparticipants or {},
                    blocked_users=req.blocked_users or [],
                    last_signal_ts=(
                        req.last_signal_ts if req.last_signal_ts is not None else now
                    ),
                )
            self.save_user(profile)
            return profile

    def save_user(self, user: UserProfile) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO users (user_id, city, intention, status, payload_json)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    city = excluded.city,
                    intention = excluded.intention,
                    status = excluded.status,
                    payload_json = excluded.payload_json
                """,
                (
                    user.user_id,
                    user.city.lower(),
                    user.intention,
                    user.status,
                    user.model_dump_json(),
                ),
            )
            self._conn.commit()

    def get_user(self, user_id: str) -> Optional[UserProfile]:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload_json FROM users WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            if row is None:
                return None
            return UserProfile.model_validate_json(row["payload_json"])

    def get_users_by_ids(self, user_ids: list[str]) -> list[UserProfile]:
        if not user_ids:
            return []
        placeholders = ",".join("?" for _ in user_ids)
        with self._lock:
            rows = self._conn.execute(
                f"SELECT payload_json FROM users WHERE user_id IN ({placeholders})",
                tuple(user_ids),
            ).fetchall()
        by_id = {}
        for row in rows:
            u = UserProfile.model_validate_json(row["payload_json"])
            by_id[u.user_id] = u
        return [by_id[uid] for uid in user_ids if uid in by_id]

    def list_waiting_users(self, city: str, intention: str) -> list[UserProfile]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT payload_json FROM users
                WHERE city = ? AND intention = ? AND status = 'waiting'
                """,
                (city.lower(), intention),
            ).fetchall()
            return [UserProfile.model_validate_json(r["payload_json"]) for r in rows]

    def update_users_status(self, user_ids: list[str], status: str) -> None:
        if not user_ids:
            return
        with self._lock:
            users = self.get_users_by_ids(user_ids)
            updates = []
            for user in users:
                user.status = status  # type: ignore[assignment]
                updates.append((status, user.model_dump_json(), user.user_id))
            self._conn.executemany(
                "UPDATE users SET status = ?, payload_json = ? WHERE user_id = ?",
                updates,
            )
            self._conn.commit()

    # ------------------------------------------------------------------
    # Partners
    # ------------------------------------------------------------------
    def upsert_partner(self, partner: PartnerVenue) -> PartnerVenue:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO partners (partner_id, city, partner_type, payload_json)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(partner_id) DO UPDATE SET
                    city = excluded.city,
                    partner_type = excluded.partner_type,
                    payload_json = excluded.payload_json
                """,
                (
                    partner.partner_id,
                    partner.city.lower(),
                    partner.partner_type,
                    partner.model_dump_json(),
                ),
            )
            self._conn.commit()
            return partner

    def list_partners(self, city: Optional[str] = None) -> list[PartnerVenue]:
        with self._lock:
            if city:
                rows = self._conn.execute(
                    "SELECT payload_json FROM partners WHERE city = ?",
                    (city.lower(),),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT payload_json FROM partners"
                ).fetchall()
            return [PartnerVenue.model_validate_json(r["payload_json"]) for r in rows]

    # ------------------------------------------------------------------
    # Spaces
    # ------------------------------------------------------------------
    def save_space(self, space: SpaceRecord) -> SpaceRecord:
        self.save_spaces([space])
        return space

    def save_spaces(self, spaces: list[SpaceRecord]) -> None:
        if not spaces:
            return
        with self._lock:
            space_rows = [
                (
                    s.space_id,
                    s.city.lower(),
                    s.intention,
                    s.created_at,
                    s.model_dump_json(),
                )
                for s in spaces
            ]
            self._conn.executemany(
                """
                INSERT INTO spaces (space_id, city, intention, created_at, payload_json)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(space_id) DO UPDATE SET
                    city = excluded.city,
                    intention = excluded.intention,
                    created_at = excluded.created_at,
                    payload_json = excluded.payload_json
                """,
                space_rows,
            )
            placeholders = ",".join("?" for _ in spaces)
            self._conn.execute(
                f"DELETE FROM space_members WHERE space_id IN ({placeholders})",
                tuple(s.space_id for s in spaces),
            )
            member_rows = [
                (s.space_id, uid) for s in spaces for uid in s.member_ids
            ]
            self._conn.executemany(
                "INSERT INTO space_members (space_id, user_id) VALUES (?, ?)",
                member_rows,
            )
            self._conn.commit()

    def get_space(self, space_id: str) -> Optional[SpaceRecord]:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload_json FROM spaces WHERE space_id = ?",
                (space_id,),
            ).fetchone()
            if row is None:
                return None
            return SpaceRecord.model_validate_json(row["payload_json"])

    def list_user_spaces(self, user_id: str) -> list[SpaceRecord]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT s.payload_json
                FROM spaces s
                INNER JOIN space_members sm ON s.space_id = sm.space_id
                WHERE sm.user_id = ?
                ORDER BY s.created_at DESC
                """,
                (user_id,),
            ).fetchall()
            return [SpaceRecord.model_validate_json(r["payload_json"]) for r in rows]

    # ------------------------------------------------------------------
    # Feedback & Counts
    # ------------------------------------------------------------------
    def count_feedback_events(
        self, user_id: str, space_id: str, event_types: tuple[str, ...]
    ) -> int:
        placeholders = ",".join("?" for _ in event_types)
        with self._lock:
            row = self._conn.execute(
                f"""
                SELECT COUNT(*) AS cnt FROM feedback_events
                WHERE user_id = ? AND space_id = ? AND event_type IN ({placeholders})
                """,
                (user_id, space_id, *event_types),
            ).fetchone()
            return int(row["cnt"]) if row else 0

    def log_feedback_event(
        self,
        user_id: str,
        space_id: str,
        event_type: str,
        rating_note: Optional[str] = None,
        created_at: Optional[float] = None,
    ) -> None:
        ts = time.time() if created_at is None else created_at
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO feedback_events (user_id, space_id, event_type, rating_note, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (user_id, space_id, event_type, rating_note, ts),
            )
            self._conn.commit()

    def get_counts(self) -> dict[str, int]:
        with self._lock:
            users_count = self._conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            waiting_count = self._conn.execute(
                "SELECT COUNT(*) FROM users WHERE status = 'waiting'"
            ).fetchone()[0]
            spaces_count = self._conn.execute("SELECT COUNT(*) FROM spaces").fetchone()[0]
            partners_count = self._conn.execute(
                "SELECT COUNT(*) FROM partners"
            ).fetchone()[0]
            return {
                "users_count": int(users_count),
                "waiting_count": int(waiting_count),
                "spaces_count": int(spaces_count),
                "partners_count": int(partners_count),
            }
