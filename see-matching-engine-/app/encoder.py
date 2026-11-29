"""Sparse/hybrid vectorization, exponential time decay, and similarity math (LightFM/TorchRec)."""

from __future__ import annotations

import math
import re
import time
from typing import Optional

from app.models import UserProfile

HALF_LIFE_SECONDS: float = 1_209_600.0  # 14 days
PRUNE_THRESHOLD: float = 0.02
TOKEN_PATTERN = re.compile(r"[^\W_]{2,}", flags=re.UNICODE)


def normalize_tag(tag: str) -> str:
    """Normalize a tag string by lowercasing and stripping surrounding whitespace."""
    return tag.strip().lower()


def vec(tags: list[str]) -> dict[str, float]:
    """Build a sparse feature vector from a list of tags.

    Rules:
    - Lowercase and strip whitespace.
    - Add +1.0 for the full normalized phrase.
    - Split into alphanumeric tokens of length >= 2; if > 1 tokens exist, add +0.5 each.
    """
    vector: dict[str, float] = {}
    for raw_tag in tags:
        phrase = normalize_tag(raw_tag)
        if not phrase:
            continue
        vector[phrase] = vector.get(phrase, 0.0) + 1.0
        tokens = TOKEN_PATTERN.findall(phrase)
        if len(tokens) > 1:
            for tok in tokens:
                vector[tok] = vector.get(tok, 0.0) + 0.5
    return vector


def compute_decay_factor(delta_t: float) -> float:
    """Compute exponential half-life decay factor gamma = 0.5^(delta_t / T_1/2)."""
    if delta_t <= 0.0:
        return 1.0
    return 0.5 ** (delta_t / HALF_LIFE_SECONDS)


def decay_learned_map(learned: dict[str, float], gamma: float) -> dict[str, float]:
    """Scale learned tag weights by gamma and prune entries with |val| < 0.02."""
    if not learned:
        return {}
    decayed: dict[str, float] = {}
    for key, val in learned.items():
        scaled = val * gamma
        if abs(scaled) >= PRUNE_THRESHOLD:
            decayed[key] = scaled
    return decayed


def apply_time_decay(
    user: UserProfile,
    now_ts: Optional[float] = None,
    mutate: bool = True,
) -> UserProfile:
    """Apply 14-day exponential time decay to a user's learned preference maps."""
    t_now = time.time() if now_ts is None else now_ts
    delta_t = max(0.0, t_now - user.last_signal_ts)
    gamma = compute_decay_factor(delta_t)

    d_int = decay_learned_map(user.learned_interests, gamma)
    d_val = decay_learned_map(user.learned_values, gamma)
    d_goal = decay_learned_map(user.learned_goals, gamma)
    d_skill = decay_learned_map(user.learned_skills, gamma)

    if mutate:
        user.learned_interests = d_int
        user.learned_values = d_val
        user.learned_goals = d_goal
        user.learned_skills = d_skill
        user.last_signal_ts = max(user.last_signal_ts, t_now)
        return user

    return user.model_copy(
        update={
            "learned_interests": d_int,
            "learned_values": d_val,
            "learned_goals": d_goal,
            "learned_skills": d_skill,
            "last_signal_ts": max(user.last_signal_ts, t_now),
        }
    )


def cold_start_lambda(spaces_completed: int) -> float:
    """Compute cold-start blending factor lambda(n) = min(0.45, 0.15 * ln(1 + n))."""
    n = max(0, spaces_completed)
    if n == 0:
        return 0.0
    return min(0.45, 0.15 * math.log(1.0 + n))


def hybrid_axis_vector(
    tags: list[str],
    learned: dict[str, float],
    spaces_completed: int,
) -> dict[str, float]:
    """Compute e_{u,a} = vec(tags) + lambda(n_u) * learned_a."""
    out = vec(tags)
    lam = cold_start_lambda(spaces_completed)
    if lam == 0.0 or not learned:
        return out
    for raw_key, weight in learned.items():
        key = normalize_tag(raw_key)
        if not key:
            continue
        merged = out.get(key, 0.0) + lam * weight
        if abs(merged) > 1e-12:
            out[key] = merged
        else:
            out.pop(key, None)
    return out


def vector_norm(v: dict[str, float]) -> float:
    """Euclidean L2 norm of a sparse dictionary vector."""
    if not v:
        return 0.0
    return math.sqrt(sum(val * val for val in v.values()))


def clipped_cosine(
    v1: dict[str, float],
    v2: dict[str, float],
    norm1: Optional[float] = None,
    norm2: Optional[float] = None,
) -> float:
    """Clipped cosine similarity max(0.0, dot(v1, v2) / (||v1|| * ||v2||))."""
    if not v1 or not v2:
        return 0.0
    n1 = vector_norm(v1) if norm1 is None else norm1
    n2 = vector_norm(v2) if norm2 is None else norm2
    if n1 <= 0.0 or n2 <= 0.0:
        return 0.0
    if len(v1) > len(v2):
        v1, v2 = v2, v1
    dot = sum(val * v2[k] for k, val in v1.items() if k in v2)
    if dot <= 0.0:
        return 0.0
    return min(1.0, dot / (n1 * n2))


class EncodedUserVectors:
    """Precomputed decayed hybrid vectors and norms for fast batch scoring."""

    __slots__ = (
        "user",
        "lam",
        "interests",
        "interests_norm",
        "values",
        "values_norm",
        "goals",
        "goals_norm",
        "skills_have",
        "skills_have_norm",
        "skills_need_hybrid",
        "skills_need_hybrid_norm",
        "retrieval",
        "retrieval_norm",
        "availability_set",
        "language_set",
        "blocked_set",
    )

    def __init__(self, user: UserProfile, now_ts: Optional[float] = None) -> None:
        decayed = apply_time_decay(user, now_ts=now_ts, mutate=False)
        self.user = decayed
        self.lam = cold_start_lambda(decayed.spaces_completed)

        self.interests = hybrid_axis_vector(
            decayed.interests, decayed.learned_interests, decayed.spaces_completed
        )
        self.interests_norm = vector_norm(self.interests)

        self.values = hybrid_axis_vector(
            decayed.values, decayed.learned_values, decayed.spaces_completed
        )
        self.values_norm = vector_norm(self.values)

        self.goals = hybrid_axis_vector(
            decayed.goals, decayed.learned_goals, decayed.spaces_completed
        )
        self.goals_norm = vector_norm(self.goals)

        self.skills_have = vec(decayed.skills_have)
        self.skills_have_norm = vector_norm(self.skills_have)

        self.skills_need_hybrid = hybrid_axis_vector(
            decayed.skills_need, decayed.learned_skills, decayed.spaces_completed
        )
        self.skills_need_hybrid_norm = vector_norm(self.skills_need_hybrid)

        # Compact Two-Tower retrieval vector combining normalized interests, values, goals, skills_have
        retrieval: dict[str, float] = {}
        for prefix, axis_vec in (
            ("int:", self.interests),
            ("val:", self.values),
            ("goal:", self.goals),
            ("skill:", self.skills_have),
        ):
            for k, val in axis_vec.items():
                retrieval[f"{prefix}{k}"] = val
        self.retrieval = retrieval
        self.retrieval_norm = vector_norm(retrieval)

        self.availability_set = {
            normalize_tag(s) for s in decayed.availability_slots if normalize_tag(s)
        }
        self.language_set = {
            normalize_tag(lang) for lang in decayed.languages if normalize_tag(lang)
        }
        self.blocked_set = set(decayed.blocked_users)
