"""Stage 2: Explicit 4-axis DLRM pairwise feature-cross scoring and mutual edge weights."""

from __future__ import annotations

import math
from dataclasses import dataclass

from app.encoder import EncodedUserVectors, clipped_cosine
from app.models import IntentionType, UserProfile

DEFAULT_AXIS_WEIGHTS: dict[IntentionType, dict[str, float]] = {
    "friendship": {
        "interests": 0.35,
        "values": 0.40,
        "goals": 0.25,
        "skills": 0.00,
    },
    "collaboration": {
        "interests": 0.20,
        "values": 0.20,
        "goals": 0.25,
        "skills": 0.35,
    },
}

MIN_UTILITY_FLOOR: float = 0.02


@dataclass(frozen=True, slots=True)
class PairScoreBreakdown:
    """Explicit 4-axis pairwise score breakdown and directional/mutual utilities."""

    user_a: str
    user_b: str
    s_int: float
    s_style: float
    s_val: float
    s_goal: float
    s_skill_a_to_b: float
    s_skill_b_to_a: float
    b_avail: float
    u_a_to_b: float
    u_b_to_a: float
    w_ij: float


def resolve_axis_weights(user: UserProfile) -> dict[str, float]:
    """Return normalized 4-axis weights for a user (override if present, else mode default)."""
    defaults = DEFAULT_AXIS_WEIGHTS[user.intention]
    override = user.axis_weights_override
    if not override:
        return dict(defaults)

    raw = {
        axis: max(0.0, float(override.get(axis, defaults[axis])))
        for axis in ("interests", "values", "goals", "skills")
    }
    total = sum(raw.values())
    if total <= 0.0:
        return dict(defaults)
    return {axis: val / total for axis, val in raw.items()}


def compute_style_similarity(user_i: UserProfile, user_j: UserProfile) -> float:
    """Compute S_style(i, j) = 1 - (1/3) * sum(|s_i[k] - s_j[k]|)."""
    si = user_i.social_style
    sj = user_j.social_style
    diff_sum = (
        abs(si.get("extraversion", 0.5) - sj.get("extraversion", 0.5))
        + abs(si.get("depth", 0.5) - sj.get("depth", 0.5))
        + abs(si.get("pace", 0.5) - sj.get("pace", 0.5))
    )
    return max(0.0, min(1.0, 1.0 - diff_sum / 3.0))


def compute_availability_bonus(
    avail_i: set[str], avail_j: set[str]
) -> float:
    """Compute B_avail(i, j) = 0.08 * |A_i & A_j| / max(1, min(|A_i|, |A_j|))."""
    if not avail_i or not avail_j:
        return 0.0
    overlap = len(avail_i & avail_j)
    denom = max(1, min(len(avail_i), len(avail_j)))
    return 0.08 * (overlap / denom)


def score_pair(
    enc_i: EncodedUserVectors,
    enc_j: EncodedUserVectors,
    weights_i: dict[str, float] | None = None,
    weights_j: dict[str, float] | None = None,
) -> PairScoreBreakdown:
    """Compute Stage 2 4-axis pairwise scores and geometric-mean mutual edge weight."""
    ui = enc_i.user
    uj = enc_j.user

    # 1. Interests Fit
    s_int = clipped_cosine(
        enc_i.interests,
        enc_j.interests,
        enc_i.interests_norm,
        enc_j.interests_norm,
    )

    # 2. Values & Social Fit
    s_style = compute_style_similarity(ui, uj)
    s_val_tags = clipped_cosine(
        enc_i.values,
        enc_j.values,
        enc_i.values_norm,
        enc_j.values_norm,
    )
    s_val = 0.65 * s_val_tags + 0.35 * s_style

    # 3. Goals Fit
    s_goal = clipped_cosine(
        enc_i.goals,
        enc_j.goals,
        enc_i.goals_norm,
        enc_j.goals_norm,
    )

    # 4. Skills Synergy (Directional Cross-Match)
    same_domain = clipped_cosine(
        enc_i.skills_have,
        enc_j.skills_have,
        enc_i.skills_have_norm,
        enc_j.skills_have_norm,
    )
    s_skill_i_to_j = 0.80 * clipped_cosine(
        enc_i.skills_need_hybrid,
        enc_j.skills_have,
        enc_i.skills_need_hybrid_norm,
        enc_j.skills_have_norm,
    ) + 0.20 * same_domain

    s_skill_j_to_i = 0.80 * clipped_cosine(
        enc_j.skills_need_hybrid,
        enc_i.skills_have,
        enc_j.skills_need_hybrid_norm,
        enc_i.skills_have_norm,
    ) + 0.20 * same_domain

    # 5. Availability Overlap Bonus
    b_avail = compute_availability_bonus(enc_i.availability_set, enc_j.availability_set)

    # 6. Mode-Specific Directional Utility
    wi = weights_i if weights_i is not None else resolve_axis_weights(ui)
    wj = weights_j if weights_j is not None else resolve_axis_weights(uj)

    u_i_to_j = min(
        1.0,
        wi["interests"] * s_int
        + wi["values"] * s_val
        + wi["goals"] * s_goal
        + wi["skills"] * s_skill_i_to_j
        + b_avail,
    )
    u_j_to_i = min(
        1.0,
        wj["interests"] * s_int
        + wj["values"] * s_val
        + wj["goals"] * s_goal
        + wj["skills"] * s_skill_j_to_i
        + b_avail,
    )

    # 7. Symmetric Mutual Edge Weight (Two-Sided Fairness)
    w_ij = math.sqrt(
        max(u_i_to_j, MIN_UTILITY_FLOOR) * max(u_j_to_i, MIN_UTILITY_FLOOR)
    )

    return PairScoreBreakdown(
        user_a=ui.user_id,
        user_b=uj.user_id,
        s_int=s_int,
        s_style=s_style,
        s_val=s_val,
        s_goal=s_goal,
        s_skill_a_to_b=s_skill_i_to_j,
        s_skill_b_to_a=s_skill_j_to_i,
        b_avail=b_avail,
        u_a_to_b=u_i_to_j,
        u_b_to_a=u_j_to_i,
        w_ij=w_ij,
    )


def score_candidate_pairs(
    encoded_users: list[EncodedUserVectors],
    candidate_pairs: list[tuple[int, int]],
) -> tuple[dict[tuple[int, int], float], dict[tuple[int, int], PairScoreBreakdown]]:
    """Score all candidate pairs and return edge weights W_ij and full breakdowns."""
    user_weights = [resolve_axis_weights(enc.user) for enc in encoded_users]
    weights: dict[tuple[int, int], float] = {}
    breakdowns: dict[tuple[int, int], PairScoreBreakdown] = {}
    for i, j in candidate_pairs:
        a, b = (i, j) if i < j else (j, i)
        bd = score_pair(
            encoded_users[a],
            encoded_users[b],
            weights_i=user_weights[a],
            weights_j=user_weights[b],
        )
        weights[(a, b)] = bd.w_ij
        breakdowns[(a, b)] = bd
    return weights, breakdowns
