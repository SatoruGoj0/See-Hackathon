"""Stage 4: 4 UI explainability cards, SEEGuide context payload, and B2B partner matching."""

from __future__ import annotations

from collections import Counter
from typing import Any

from app.encoder import clipped_cosine, normalize_tag, vec, vector_norm
from app.models import IntentionType, PartnerVenue, UserProfile
from app.optimizer import GroupMetrics
from app.scorer import PairScoreBreakdown

CENTRAL_TBILISI_HUBS = {"vera", "sololaki", "vake"}


def _top_axis_tags(
    member_tag_lists: list[list[str]],
    limit: int = 4,
) -> list[str]:
    """Return top recurring tags in a group, prioritizing shared tags (>= 2 members)."""
    counts: Counter[str] = Counter()
    display_form: dict[str, str] = {}
    for tags in member_tag_lists:
        seen_in_member: set[str] = set()
        for raw in tags:
            norm = normalize_tag(raw)
            if not norm or norm in seen_in_member:
                continue
            seen_in_member.add(norm)
            counts[norm] += 1
            display_form.setdefault(norm, raw.strip())

    if not counts:
        return []

    ordered = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    shared = [display_form[tag] for tag, cnt in ordered if cnt >= 2]
    if len(shared) >= limit:
        return shared[:limit]

    fallback = [display_form[tag] for tag, _ in ordered if display_form[tag] not in shared]
    return (shared + fallback)[:limit]


def _describe_social_vibe(members: list[UserProfile]) -> tuple[str, list[str]]:
    """Summarize friendship group social energy and cultural mix."""
    exts = [m.social_style.get("extraversion", 0.5) for m in members]
    mu = sum(exts) / len(exts)
    has_starters = any(e >= 0.65 for e in exts)
    has_listeners = any(e <= 0.45 for e in exts)
    segments = sorted({m.segment.replace("_", " ") for m in members})

    if has_starters and has_listeners:
        summary = "Balanced mix of starters & thoughtful listeners"
    elif mu >= 0.65:
        summary = "High-energy circle ready to spark lively plans"
    elif mu <= 0.40:
        summary = "Calm, thoughtful group built for unhurried conversation"
    else:
        summary = "Warm, approachable rhythm with natural conversational flow"

    tags = ["balanced energy" if (has_starters and has_listeners) else "aligned social pace"]
    if len(segments) >= 2 and all(m.open_to_cultural_mix for m in members):
        tags.append("cultural mix")
    return summary, tags


def build_why_together_cards(
    members: list[UserProfile],
    pair_breakdowns: list[PairScoreBreakdown],
    metrics: GroupMetrics,
    intention: IntentionType,
) -> list[dict[str, Any]]:
    """Produce the 4 structured explainability cards matching the SEE mobile UI."""
    n_pairs = max(1, len(pair_breakdowns))
    avg_int = round(sum(b.s_int for b in pair_breakdowns) / n_pairs, 3)
    avg_goal = round(sum(b.s_goal for b in pair_breakdowns) / n_pairs, 3)
    avg_val = round(sum(b.s_val for b in pair_breakdowns) / n_pairs, 3)

    top_interests = _top_axis_tags([m.interests for m in members], limit=4)
    top_goals = _top_axis_tags([m.goals for m in members], limit=4)
    top_values = _top_axis_tags([m.values for m in members], limit=4)

    card1 = {
        "key": "creative_energy",
        "title": "Creative Energy",
        "subtitle": "Shared Interests",
        "score": avg_int,
        "tags": top_interests,
        "summary": (
            f"Overlapping interests in {', '.join(top_interests[:3])}"
            if top_interests
            else "Fresh mix of perspectives to explore together"
        ),
    }

    card2 = {
        "key": "build_together",
        "title": "Build Together",
        "subtitle": "Shared Goals",
        "score": avg_goal,
        "tags": top_goals,
        "summary": (
            f"Aligned around {', '.join(top_goals[:3])}"
            if top_goals
            else "Compatible momentum for shared milestones"
        ),
    }

    card3 = {
        "key": "similar_values",
        "title": "Similar Values",
        "subtitle": "Mindset & Style",
        "score": avg_val,
        "tags": top_values,
        "summary": (
            f"Grounded in {', '.join(top_values[:3])}"
            if top_values
            else "Compatible conversation depth and social pace"
        ),
    }

    if intention == "collaboration":
        distinct_roles = sorted(
            {m.primary_role.strip().lower() for m in members if m.primary_role.strip()}
        )
        top_skills = _top_axis_tags([m.skills_have for m in members], limit=4)
        card4 = {
            "key": "balanced_skills",
            "title": "Balanced Skills",
            "subtitle": "Complementary Roles",
            "score": round(metrics.group_balance, 3),
            "roles": distinct_roles,
            "tags": top_skills or distinct_roles,
            "summary": f"Covers {len(distinct_roles)} complementary roles ({', '.join(distinct_roles[:4])})",
        }
    else:
        vibe_summary, vibe_tags = _describe_social_vibe(members)
        card4 = {
            "key": "social_vibe",
            "title": "Social Vibe",
            "subtitle": "Group Energy",
            "score": round(metrics.group_balance, 3),
            "tags": vibe_tags,
            "summary": vibe_summary,
        }

    return [card1, card2, card3, card4]


def build_seeguide_context(
    members: list[UserProfile],
    cards: list[dict[str, Any]],
    intention: IntentionType,
    city: str,
) -> dict[str, Any]:
    """Generate deterministic structured JSON context for SEEGuide LLM / template layer."""
    interests_tags = cards[0].get("tags", [])
    goals_tags = cards[1].get("tags", [])
    values_tags = cards[2].get("tags", [])

    shared_hooks: list[str] = []
    for tag in [*interests_tags, *goals_tags, *values_tags]:
        if tag not in shared_hooks:
            shared_hooks.append(tag)

    primary_hook = shared_hooks[0].title() if shared_hooks else "Tbilisi"
    if intention == "collaboration":
        suggested_title = f"{primary_hook} Builders · {city}"
    else:
        suggested_title = f"{primary_hook} Circle · {city}"

    ranked_axes = sorted(
        [
            ("interests", cards[0]["score"], interests_tags),
            ("goals", cards[1]["score"], goals_tags),
            ("values", cards[2]["score"], values_tags),
        ],
        key=lambda item: -item[1],
    )
    top_axis_1, top_axis_2 = ranked_axes[0], ranked_axes[1]
    hook_a = ", ".join(top_axis_1[2][:2]) or top_axis_1[0]
    hook_b = ", ".join(top_axis_2[2][:2]) or top_axis_2[0]
    why_summary = (
        f"Strongest alignment on {top_axis_1[0]} ({hook_a}) and {top_axis_2[0]} ({hook_b})."
    )

    hook_1 = shared_hooks[0] if len(shared_hooks) > 0 else "your current focus"
    hook_2 = shared_hooks[1] if len(shared_hooks) > 1 else "Tbilisi"
    hook_3 = shared_hooks[2] if len(shared_hooks) > 2 else hook_1

    if intention == "collaboration":
        icebreakers = [
            f"What's one thing you're building or exploring around {hook_1} right now?",
            f"If this group teamed up on a 2-week sprint in {city}, what role would you jump into first?",
            f"What's a challenge you've hit around {hook_2} that someone else's skillset here might unlock?",
        ]
    else:
        icebreakers = [
            f"What first drew you into {hook_1}, and what's a favorite spot in {city} to unwind?",
            f"Looking at {hook_2} and {hook_3}, what kind of weekend plan sounds ideal to you right now?",
            f"What's one small win or curiosity from this week you'd love to share with the table?",
        ]

    return {
        "suggested_space_title": suggested_title,
        "why_together_summary": why_summary,
        "shared_hooks": shared_hooks[:8],
        "starter_icebreakers": icebreakers,
    }


def match_partners_for_space(
    members: list[UserProfile],
    partners: list[PartnerVenue],
    intention: IntentionType,
    city: str,
    top_n: int = 3,
) -> list[dict[str, Any]]:
    """Rank eligible B2B partners using Two-Tower group centroid <-> venue scoring."""
    group_size = len(members)
    if group_size == 0 or not partners:
        return []

    # Build Space centroid vector v_G = average of members' interests + goals + skills_have vectors
    centroid: dict[str, float] = {}
    for member in members:
        m_vec = vec(member.interests + member.goals + member.skills_have)
        for k, val in m_vec.items():
            centroid[k] = centroid.get(k, 0.0) + val / group_size
    centroid_norm = vector_norm(centroid)

    scored: list[tuple[float, PartnerVenue, str]] = []
    for partner in partners:
        if partner.city.lower() != city.lower():
            continue
        if intention not in partner.supported_intentions:
            continue
        if not (partner.min_group_size <= group_size <= partner.max_group_size):
            continue

        p_vec = vec(partner.tags)
        tag_sim = clipped_cosine(centroid, p_vec, norm1=centroid_norm)

        p_dist = partner.district.strip().lower()
        frac_in_district = (
            sum(1 for m in members if m.district.strip().lower() == p_dist)
            / group_size
        )
        district_prox = (
            max(frac_in_district, 0.5)
            if p_dist in CENTRAL_TBILISI_HUBS
            else frac_in_district
        )

        if (
            (intention == "collaboration" and partner.partner_type == "meeting")
            or (
                intention == "friendship"
                and partner.partner_type in ("experience", "meeting")
            )
        ):
            intention_fit = 1.0
        else:
            intention_fit = 0.6

        pilot_boost = 1.0 if partner.is_pilot_partner else 0.0

        total_score = (
            0.55 * tag_sim
            + 0.25 * district_prox
            + 0.12 * intention_fit
            + 0.08 * pilot_boost
        )

        # Build concise 1-line match reason
        reasons: list[str] = []
        if tag_sim >= 0.25:
            reasons.append("matches group vibe & tags")
        if frac_in_district > 0:
            reasons.append(f"close to members in {partner.district}")
        elif p_dist in CENTRAL_TBILISI_HUBS:
            reasons.append(f"central {partner.district} hub")
        if partner.is_pilot_partner:
            reasons.append("active SEE pilot partner")
        if not reasons:
            reasons.append(f"fits {group_size}-person {intention} meetup")

        scored.append(
            (
                total_score,
                partner,
                f"{partner.partner_type.capitalize()} venue in {partner.district} — {', '.join(reasons)}.",
            )
        )

    scored.sort(
        key=lambda item: (
            -item[0],
            not item[1].is_pilot_partner,
            item[1].partner_id,
        )
    )

    results: list[dict[str, Any]] = []
    for score, partner, reason in scored[:top_n]:
        results.append(
            {
                "partner_id": partner.partner_id,
                "name": partner.name,
                "partner_type": partner.partner_type,
                "district": partner.district,
                "address": partner.address,
                "price_tier": partner.price_tier,
                "is_pilot_partner": partner.is_pilot_partner,
                "tags": partner.tags,
                "score": round(score, 4),
                "match_reason": reason,
            }
        )
    return results
