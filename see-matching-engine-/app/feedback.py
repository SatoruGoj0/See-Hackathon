"""Stage 5: Real-time online preference, reliability, and axis-weight updater."""

from __future__ import annotations

import time
from typing import Any, Optional

from app.encoder import EncodedUserVectors, apply_time_decay, normalize_tag
from app.models import FeedbackEventType, SpaceRecord, UserProfile
from app.scorer import DEFAULT_AXIS_WEIGHTS, score_pair
from app.storage import Storage

SIGNAL_STRENGTHS: dict[FeedbackEventType, float] = {
    "message_sent": 0.10,
    "meetup_rsvp": 0.60,
    "partner_checkin": 1.50,
    "space_rating_positive": 1.20,
    "space_rating_negative": -1.00,
    "no_show": -1.50,
}

LEARNING_RATE: float = 0.20
MAX_MESSAGE_SIGNALS_PER_SPACE: int = 5
LEARNED_MIN: float = -2.0
LEARNED_MAX: float = 3.0


def _clamp(val: float, low: float, high: float) -> float:
    return max(low, min(high, val))


def _centroid_tag_frequencies(
    others: list[UserProfile], axis_attr: str
) -> dict[str, float]:
    """Compute freq_G(t) across other Space members G \\ {u}."""
    if not others:
        return {}
    counts: dict[str, int] = {}
    for member in others:
        raw_tags: list[str] = getattr(member, axis_attr, [])
        unique_tags = {normalize_tag(t) for t in raw_tags if normalize_tag(t)}
        for tag in unique_tags:
            counts[tag] = counts.get(tag, 0) + 1
    denom = float(len(others))
    return {tag: cnt / denom for tag, cnt in counts.items()}


def _nudge_axis_weights(
    user: UserProfile,
    others: list[UserProfile],
    space: SpaceRecord,
    positive: bool,
    now_ts: float,
) -> None:
    """Nudge axis_weights_override toward or away from the Space's strongest axis."""
    if not others:
        return

    enc_u = EncodedUserVectors(user, now_ts=now_ts)
    active_axes = (
        ("interests", "values", "goals", "skills")
        if space.intention == "collaboration"
        else ("interests", "values", "goals")
    )
    axis_totals = {axis: 0.0 for axis in active_axes}
    for other in others:
        bd = score_pair(enc_u, EncodedUserVectors(other, now_ts=now_ts))
        axis_totals["interests"] += bd.s_int
        axis_totals["values"] += bd.s_val
        axis_totals["goals"] += bd.s_goal
        if "skills" in axis_totals:
            axis_totals["skills"] += bd.s_skill_a_to_b

    strongest_axis = max(axis_totals.items(), key=lambda item: item[1])[0]

    base = dict(
        user.axis_weights_override
        if user.axis_weights_override
        else DEFAULT_AXIS_WEIGHTS[space.intention]
    )
    step = 0.03 if positive else -0.03
    base[strongest_axis] = max(0.02, base.get(strongest_axis, 0.25) + step)

    for k in ("interests", "values", "goals", "skills"):
        if k in active_axes:
            base[k] = max(0.02, base.get(k, 0.0))
        else:
            base[k] = 0.0
    total = sum(base.values())
    if total > 0.0:
        user.axis_weights_override = {k: round(v / total, 4) for k, v in base.items()}


def format_top_learned_preferences(
    user: UserProfile, top_n: int = 5
) -> dict[str, list[dict[str, Any]]]:
    """Return top learned preference entries per axis sorted by |weight| descending."""
    axes = {
        "interests": user.learned_interests,
        "values": user.learned_values,
        "goals": user.learned_goals,
        "skills": user.learned_skills,
    }
    out: dict[str, list[dict[str, Any]]] = {}
    for axis_name, mapping in axes.items():
        ranked = sorted(mapping.items(), key=lambda kv: (-abs(kv[1]), kv[0]))[:top_n]
        out[axis_name] = [{"tag": k, "weight": round(v, 4)} for k, v in ranked]
    return out


def process_feedback(
    storage: Storage,
    user_id: str,
    space_id: str,
    event_type: FeedbackEventType,
    rating_note: Optional[str] = None,
    now_ts: Optional[float] = None,
) -> dict[str, Any]:
    """Execute Stage 5 online updates for a user's feedback event in a Space."""
    t_now = time.time() if now_ts is None else now_ts

    user = storage.get_user(user_id)
    if user is None:
        raise KeyError(f"User '{user_id}' not found")

    space = storage.get_space(space_id)
    if space is None:
        raise KeyError(f"Space '{space_id}' not found")

    if user_id not in space.member_ids:
        raise ValueError(f"User '{user_id}' is not a member of Space '{space_id}'")

    # Enforce per-Space cap on message_sent activity signals
    if event_type == "message_sent":
        prior_msgs = storage.count_feedback_events(
            user_id, space_id, ("message_sent",)
        )
        if prior_msgs >= MAX_MESSAGE_SIGNALS_PER_SPACE:
            return {
                "user_id": user.user_id,
                "space_id": space_id,
                "event_type": event_type,
                "applied": False,
                "reliability_score": user.reliability_score,
                "spaces_completed": user.spaces_completed,
                "axis_weights_override": user.axis_weights_override,
                "top_learned_preferences": format_top_learned_preferences(user),
            }

    # 1. Apply 14-day exponential time decay
    apply_time_decay(user, now_ts=t_now, mutate=True)

    # 2. Compute centroid tags of G \ {u}
    other_ids = [mid for mid in space.member_ids if mid != user_id]
    others = storage.get_users_by_ids(other_ids)

    delta = SIGNAL_STRENGTHS[event_type]

    # 3. Update learned_* maps
    axis_pairs = (
        ("interests", "learned_interests"),
        ("values", "learned_values"),
        ("goals", "learned_goals"),
        ("skills_have", "learned_skills"),
    )
    for profile_attr, learned_attr in axis_pairs:
        freqs = _centroid_tag_frequencies(others, profile_attr)
        learned_map: dict[str, float] = getattr(user, learned_attr)
        for tag, freq in freqs.items():
            updated = learned_map.get(tag, 0.0) + delta * LEARNING_RATE * freq
            learned_map[tag] = _clamp(updated, LEARNED_MIN, LEARNED_MAX)

    # 4. Update reliability_score
    if event_type in ("partner_checkin", "meetup_rsvp"):
        user.reliability_score = round(_clamp(user.reliability_score + 0.05, 0.1, 1.0), 4)
    elif event_type == "no_show":
        user.reliability_score = round(_clamp(user.reliability_score - 0.15, 0.1, 1.0), 4)

    # 5. On partner_checkin or space_rating_*: increment spaces_completed once per Space & record coparticipants
    if event_type in (
        "partner_checkin",
        "space_rating_positive",
        "space_rating_negative",
    ):
        prior_completions = storage.count_feedback_events(
            user_id,
            space_id,
            ("partner_checkin", "space_rating_positive", "space_rating_negative"),
        )
        if prior_completions == 0:
            user.spaces_completed += 1
        for other_id in other_ids:
            user.past_coparticipants[other_id] = t_now

    # 6. Nudge axis_weights_override on explicit Space rating
    if event_type == "space_rating_positive":
        _nudge_axis_weights(user, others, space, positive=True, now_ts=t_now)
    elif event_type == "space_rating_negative":
        _nudge_axis_weights(user, others, space, positive=False, now_ts=t_now)

    user.last_signal_ts = t_now
    storage.save_user(user)
    storage.log_feedback_event(
        user_id=user_id,
        space_id=space_id,
        event_type=event_type,
        rating_note=rating_note,
        created_at=t_now,
    )

    return {
        "user_id": user.user_id,
        "space_id": space_id,
        "event_type": event_type,
        "applied": True,
        "reliability_score": user.reliability_score,
        "spaces_completed": user.spaces_completed,
        "axis_weights_override": user.axis_weights_override,
        "top_learned_preferences": format_top_learned_preferences(user),
    }
