"""Comprehensive pytest suite for the SEE Central Matching Engine."""

from __future__ import annotations

import math
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.encoder import (
    HALF_LIFE_SECONDS,
    EncodedUserVectors,
    apply_time_decay,
    clipped_cosine,
    cold_start_lambda,
    vec,
)
from app.main import create_app, run_matching_pipeline
from app.models import MatchSpacesRequest, UserProfile, UserUpsertRequest
from app.optimizer import optimize_spaces
from app.retriever import retrieve_candidate_pairs
from app.scorer import score_candidate_pairs, score_pair
from app.storage import Storage
from seed import seed_storage


def _make_user(
    user_id: str,
    *,
    name: str | None = None,
    intention: str = "collaboration",
    district: str = "Vera",
    languages: list[str] | None = None,
    segment: str = "entrepreneur_builder",
    open_to_cultural_mix: bool = True,
    availability_slots: list[str] | None = None,
    interests: list[str] | None = None,
    values: list[str] | None = None,
    goals: list[str] | None = None,
    skills_have: list[str] | None = None,
    skills_need: list[str] | None = None,
    primary_role: str = "tech",
    extraversion: float = 0.55,
    depth: float = 0.75,
    pace: float = 0.65,
    reliability_score: float = 0.85,
    spaces_completed: int = 0,
    learned_interests: dict[str, float] | None = None,
    blocked_users: list[str] | None = None,
    past_coparticipants: dict[str, float] | None = None,
    wait_since_ts: float | None = None,
) -> UserProfile:
    now = 1_700_000_000.0
    return UserProfile(
        user_id=user_id,
        name=name or user_id,
        intention=intention,  # type: ignore[arg-type]
        status="waiting",
        city="Tbilisi",
        district=district,
        languages=languages or ["en", "ka"],
        segment=segment,  # type: ignore[arg-type]
        open_to_cultural_mix=open_to_cultural_mix,
        availability_slots=availability_slots or ["weekday_evening"],
        interests=interests if interests is not None else ["ai", "specialty coffee"],
        values=values if values is not None else ["curiosity", "growth"],
        goals=goals if goals is not None else ["build startup", "ship mvp"],
        skills_have=skills_have if skills_have is not None else ["backend"],
        skills_need=skills_need if skills_need is not None else ["design"],
        primary_role=primary_role,
        social_style={"extraversion": extraversion, "depth": depth, "pace": pace},
        reliability_score=reliability_score,
        wait_since_ts=wait_since_ts if wait_since_ts is not None else now - 3600,
        spaces_completed=spaces_completed,
        learned_interests=learned_interests or {},
        blocked_users=blocked_users or [],
        past_coparticipants=past_coparticipants or {},
        last_signal_ts=now,
    )


def test_1_cold_start_safety() -> None:
    """New users with spaces_completed == 0 match purely on content (lambda = 0)."""
    assert cold_start_lambda(0) == 0.0
    assert math.isclose(cold_start_lambda(1), 0.15 * math.log(2.0), rel_tol=1e-6)
    assert cold_start_lambda(100) == 0.45

    # Even if learned_interests contains a strong unrelated tag, lambda(0) == 0 ignores it
    u1 = _make_user(
        "u1",
        spaces_completed=0,
        interests=["design", "film"],
        values=["curiosity", "kindness"],
        goals=["build startup"],
        skills_have=["ui/ux"],
        skills_need=["backend"],
        learned_interests={"blockchain": 2.5},
    )
    u2 = _make_user(
        "u2",
        spaces_completed=0,
        interests=["design", "film"],
        values=["curiosity", "kindness"],
        goals=["build startup"],
        skills_have=["backend"],
        skills_need=["ui/ux"],
    )
    u3 = _make_user(
        "u3",
        spaces_completed=0,
        interests=["blockchain"],
        values=["discipline"],
        goals=["fitness"],
        skills_have=["finance"],
        skills_need=["sales"],
    )

    e1 = EncodedUserVectors(u1, now_ts=u1.last_signal_ts)
    e2 = EncodedUserVectors(u2, now_ts=u2.last_signal_ts)
    e3 = EncodedUserVectors(u3, now_ts=u3.last_signal_ts)

    assert "blockchain" not in e1.interests
    bd_12 = score_pair(e1, e2)
    bd_13 = score_pair(e1, e3)

    assert math.isclose(bd_12.s_int, 1.0, rel_tol=1e-6)
    assert math.isclose(bd_12.s_goal, 1.0, rel_tol=1e-6)
    assert math.isclose(bd_12.s_val, 1.0, rel_tol=1e-6)
    assert bd_12.s_skill_a_to_b >= 0.80
    assert bd_13.s_int == 0.0
    assert bd_12.w_ij > bd_13.w_ij


def test_2_two_sided_fairness() -> None:
    """Asymmetric pair where U(A->B) is high and U(B->A) is near zero is penalized by geometric mean."""
    # A needs backend (which B has), B needs marketing/sales (which A lacks),
    # and A has custom override prioritizing skills heavily while B prioritizes interests/goals.
    user_a = _make_user(
        "a",
        intention="collaboration",
        interests=["ai"],
        values=["growth"],
        goals=["ship mvp"],
        skills_have=["python"],
        skills_need=["backend", "cloud", "databases"],
        availability_slots=["weekday_evening"],
    )
    user_a.axis_weights_override = {
        "interests": 0.1,
        "values": 0.1,
        "goals": 0.1,
        "skills": 0.7,
    }
    user_b = _make_user(
        "b",
        intention="collaboration",
        interests=["ceramics"],
        values=["tradition"],
        goals=["open bakery"],
        skills_have=["backend", "cloud", "databases"],
        skills_need=["pastry"],
        availability_slots=["weekend_morning"],
        extraversion=0.0,
        depth=0.0,
        pace=0.0,
    )
    user_a.social_style = {"extraversion": 1.0, "depth": 1.0, "pace": 1.0}

    ea = EncodedUserVectors(user_a, now_ts=user_a.last_signal_ts)
    eb = EncodedUserVectors(user_b, now_ts=user_b.last_signal_ts)
    bd = score_pair(ea, eb)

    # U(A->B) gets 0.7 * 0.8 = 0.56+, while U(B->A) is 0.0 (floored at 0.02)
    assert bd.u_a_to_b > 0.50
    assert bd.u_b_to_a < 0.05
    expected_w = math.sqrt(max(bd.u_a_to_b, 0.02) * max(bd.u_b_to_a, 0.02))
    assert math.isclose(bd.w_ij, expected_w, rel_tol=1e-6)
    assert bd.w_ij < (bd.u_a_to_b + bd.u_b_to_a) / 2.0


def test_3_collaboration_role_balance() -> None:
    """Optimizer splits 8 collaboration users (4 tech, 2 design, 2 product) into 2 balanced 4-person Spaces."""
    users = [
        _make_user(f"tech_{i}", primary_role="tech", skills_have=["backend"], skills_need=["design", "product"])
        for i in range(4)
    ] + [
        _make_user(f"design_{i}", primary_role="design", skills_have=["design"], skills_need=["backend", "product"])
        for i in range(2)
    ] + [
        _make_user(f"prod_{i}", primary_role="product", skills_have=["product"], skills_need=["backend", "design"])
        for i in range(2)
    ]

    now = users[0].last_signal_ts
    encoded = [EncodedUserVectors(u, now_ts=now) for u in users]
    pairs, elig, _ = retrieve_candidate_pairs(encoded, now_ts=now)
    weights, breakdowns = score_candidate_pairs(encoded, pairs)
    groups, metrics_list, unmatched = optimize_spaces(
        encoded, weights, breakdowns, elig, intention="collaboration", min_size=4, max_size=6, now_ts=now
    )

    assert len(groups) == 2
    assert unmatched == []
    assert sorted(len(g) for g in groups) == [4, 4]

    for g, m in zip(groups, metrics_list):
        roles = [users[idx].primary_role for idx in g]
        # Neither group clumps all 4 engineers together; each gets 2 tech + 1 design + 1 product
        assert roles.count("tech") == 2
        assert roles.count("design") == 1
        assert roles.count("product") == 1
        assert m.group_balance > 0.70


def test_4_anti_fifth_wheel_floor() -> None:
    """An incompatible outlier is kept out of a high-cohesion 4-person Space."""
    core_users = [
        _make_user(
            f"core_{i}",
            intention="friendship",
            interests=["specialty coffee", "indie film", "hiking"],
            values=["kindness", "curiosity", "authenticity"],
            goals=["new friends", "weekend adventures"],
            availability_slots=["weekday_evening"],
            extraversion=0.45 + 0.08 * i,
            depth=0.80,
            pace=0.60,
            segment="georgian_student" if i % 2 == 0 else "international_student",
        )
        for i in range(4)
    ]
    outlier = _make_user(
        "outlier",
        intention="friendship",
        interests=["cryptocurrency", "motorsport"],
        values=["dominance"],
        goals=["networking"],
        availability_slots=["weekend_morning"],
        extraversion=0.0,
        depth=0.0,
        pace=0.0,
        reliability_score=0.20,
        wait_since_ts=core_users[0].wait_since_ts + 1000,
    )

    users = core_users + [outlier]
    now = core_users[0].last_signal_ts
    encoded = [EncodedUserVectors(u, now_ts=now) for u in users]
    pairs, elig, _ = retrieve_candidate_pairs(encoded, now_ts=now)
    weights, breakdowns = score_candidate_pairs(encoded, pairs)
    groups, _, unmatched = optimize_spaces(
        encoded, weights, breakdowns, elig, intention="friendship", min_size=4, max_size=6, now_ts=now
    )

    assert len(groups) == 1
    assert len(groups[0]) == 4
    formed_ids = {users[idx].user_id for idx in groups[0]}
    assert "outlier" not in formed_ids
    assert [users[idx].user_id for idx in unmatched] == ["outlier"]


def test_5_no_awkward_stranding() -> None:
    """8 compatible users split cleanly into 4 + 4 (not 6 + 2 leaving 2 stranded)."""
    users = [
        _make_user(
            f"u_{i}",
            intention="friendship",
            interests=["coffee", "hiking", "film"],
            values=["curiosity", "kindness"],
            goals=["new friends"],
            extraversion=0.40 + 0.05 * i,
            segment="georgian_student" if i % 2 == 0 else "creative_pro",
        )
        for i in range(8)
    ]
    now = users[0].last_signal_ts
    encoded = [EncodedUserVectors(u, now_ts=now) for u in users]
    pairs, elig, _ = retrieve_candidate_pairs(encoded, now_ts=now)
    weights, breakdowns = score_candidate_pairs(encoded, pairs)
    groups, _, unmatched = optimize_spaces(
        encoded, weights, breakdowns, elig, intention="friendship", min_size=4, max_size=6, now_ts=now
    )

    assert unmatched == []
    assert sorted(len(g) for g in groups) == [4, 4]


def test_6_explainability_and_b2b_partner_match(tmp_path: Path) -> None:
    """Every formed Space has shared_ground_pct in [60, 99], 4 cards, SEEGuide context, and Tbilisi partners."""
    storage = Storage(db_path=str(tmp_path / "seed_test.db"))
    seed_storage(storage)

    for intention in ("collaboration", "friendship"):
        res = run_matching_pipeline(
            storage,
            MatchSpacesRequest(
                city="Tbilisi",
                intention=intention,  # type: ignore[arg-type]
                min_size=4,
                max_size=6,
                dry_run=False,
            ),
        )
        assert len(res.spaces) >= 2
        assert res.unmatched_user_ids == []

        for space in res.spaces:
            assert 4 <= len(space.member_ids) <= 6
            assert 60 <= space.shared_ground_pct <= 99
            assert len(space.why_together_cards) == 4
            card_keys = [c["key"] for c in space.why_together_cards]
            assert card_keys[:3] == ["creative_energy", "build_together", "similar_values"]
            assert card_keys[3] == (
                "balanced_skills" if intention == "collaboration" else "social_vibe"
            )
            ctx = space.seeguide_context
            assert ctx["suggested_space_title"]
            assert ctx["why_together_summary"]
            assert len(ctx["starter_icebreakers"]) == 3
            assert 1 <= len(space.recommended_partners) <= 3
            for p in space.recommended_partners:
                assert p["match_reason"]
                assert p["partner_id"].startswith("prt_")


def test_7_online_feedback_and_time_decay(tmp_path: Path) -> None:
    """partner_checkin boosts reliability & shifts learned_*; no_show reduces reliability; 14-day decay shrinks weights."""
    storage = Storage(db_path=str(tmp_path / "feedback_test.db"))
    seed_storage(storage)

    match_res = run_matching_pipeline(
        storage,
        MatchSpacesRequest(city="Tbilisi", intention="collaboration", dry_run=False),
    )
    space = match_res.spaces[0]
    uid_positive = space.member_ids[0]
    uid_noshow = space.member_ids[1]

    before_pos = storage.get_user(uid_positive)
    before_noshow = storage.get_user(uid_noshow)
    assert before_pos is not None and before_noshow is not None

    from app.feedback import process_feedback

    # Positive check-in
    fb1 = process_feedback(storage, uid_positive, space.space_id, "partner_checkin")
    assert fb1["reliability_score"] == round(min(1.0, before_pos.reliability_score + 0.05), 4)
    assert fb1["spaces_completed"] == 1

    # Duplicate completion signal in same Space should NOT double-increment spaces_completed
    fb2 = process_feedback(storage, uid_positive, space.space_id, "space_rating_positive")
    assert fb2["spaces_completed"] == 1
    assert fb2["axis_weights_override"] is not None
    assert math.isclose(sum(fb2["axis_weights_override"].values()), 1.0, abs_tol=1e-2)

    after_pos = storage.get_user(uid_positive)
    assert after_pos is not None
    assert len(after_pos.learned_interests) > 0
    assert all(v > 0.0 for v in after_pos.learned_interests.values())
    assert set(after_pos.past_coparticipants.keys()) == set(space.member_ids) - {uid_positive}

    # No-show reduces reliability
    fb_ns = process_feedback(storage, uid_noshow, space.space_id, "no_show")
    assert fb_ns["reliability_score"] == round(max(0.1, before_noshow.reliability_score - 0.15), 4)

    # Time decay: after 14 days, weights halve; tiny weights < 0.02 prune out
    decay_user = _make_user(
        "decay_u",
        learned_interests={"coffee": 1.0, "tiny_tag": 0.03},
    )
    t_future = decay_user.last_signal_ts + HALF_LIFE_SECONDS
    decayed = apply_time_decay(decay_user, now_ts=t_future, mutate=False)
    assert math.isclose(decayed.learned_interests["coffee"], 0.5, rel_tol=1e-6)
    assert "tiny_tag" not in decayed.learned_interests


def test_8_end_to_end_fastapi_flow(tmp_path: Path) -> None:
    """Full TestClient integration test: seed -> match -> get space -> feedback -> debug & profile edit."""
    app = create_app(db_path=str(tmp_path / "e2e.db"))
    seed_storage(app.state.storage)
    client = TestClient(app)

    # Health check
    h = client.get("/health")
    assert h.status_code == 200
    assert h.json() == {
        "status": "ok",
        "users_count": 24,
        "waiting_count": 24,
        "spaces_count": 0,
        "partners_count": 8,
    }

    # List partners
    partners_resp = client.get("/api/v1/partners?city=Tbilisi")
    assert partners_resp.status_code == 200
    assert len(partners_resp.json()) == 8

    # Match collaboration pool
    match_resp = client.post(
        "/api/v1/spaces/match",
        json={
            "city": "Tbilisi",
            "intention": "collaboration",
            "min_size": 4,
            "max_size": 6,
            "dry_run": False,
        },
    )
    assert match_resp.status_code == 200
    match_data = match_resp.json()
    assert match_data["matched_count"] == 12
    assert len(match_data["spaces"]) >= 2

    space_id = match_data["spaces"][0]["space_id"]
    first_member = match_data["spaces"][0]["member_ids"][0]

    # Get Space detail
    space_resp = client.get(f"/api/v1/spaces/{space_id}")
    assert space_resp.status_code == 200
    space_detail = space_resp.json()
    assert len(space_detail["member_profiles"]) == len(space_detail["member_ids"])
    assert len(space_detail["why_together_cards"]) == 4

    # Get user spaces
    user_spaces_resp = client.get(f"/api/v1/users/{first_member}/spaces")
    assert user_spaces_resp.status_code == 200
    assert any(s["space_id"] == space_id for s in user_spaces_resp.json())

    # Submit feedback
    fb_resp = client.post(
        "/api/v1/feedback",
        json={
            "user_id": first_member,
            "space_id": space_id,
            "event_type": "partner_checkin",
        },
    )
    assert fb_resp.status_code == 200
    fb_data = fb_resp.json()
    assert fb_data["applied"] is True
    assert fb_data["spaces_completed"] == 1
    assert fb_data["reliability_score"] > 0.75

    # Edit user profile via POST /api/v1/users and verify behavioral state is preserved
    user_before = client.get(f"/api/v1/users/{first_member}").json()
    edit_payload = dict(user_before)
    edit_payload["district"] = "Sololaki"
    edit_payload["interests"] = [*user_before["interests"], "architecture"]
    upsert_resp = client.post("/api/v1/users", json=edit_payload)
    assert upsert_resp.status_code == 200
    user_after = upsert_resp.json()
    assert user_after["district"] == "Sololaki"
    assert user_after["spaces_completed"] == 1
    assert user_after["reliability_score"] == user_before["reliability_score"]
    assert user_after["learned_interests"] == user_before["learned_interests"]

    # Debug endpoints
    dbg_user = client.get(f"/api/v1/debug/users/{first_member}")
    assert dbg_user.status_code == 200
    assert dbg_user.json()["cold_start_lambda"] > 0.0

    dbg_space = client.get(f"/api/v1/debug/spaces/{space_id}")
    assert dbg_space.status_code == 200
    assert len(dbg_space.json()["edge_matrix"]) == len(space_detail["member_ids"])


def test_hard_filters_block_and_cooldown() -> None:
    """Blocked users and recent (<30d) co-participants are never paired together."""
    now = 1_700_000_000.0
    u1 = _make_user("u1", blocked_users=["u2"], wait_since_ts=now - 1000)
    u2 = _make_user("u2", wait_since_ts=now - 1000)
    u3 = _make_user("u3", past_coparticipants={"u4": now - 100_000}, wait_since_ts=now - 1000)
    u4 = _make_user("u4", wait_since_ts=now - 1000)
    u5 = _make_user("u5", languages=["fr"], wait_since_ts=now - 1000)

    encoded = [EncodedUserVectors(u, now_ts=now) for u in (u1, u2, u3, u4, u5)]
    pairs, _, _ = retrieve_candidate_pairs(encoded, now_ts=now)
    pair_ids = {(encoded[a].user.user_id, encoded[b].user.user_id) for a, b in pairs}

    assert ("u1", "u2") not in pair_ids
    assert ("u3", "u4") not in pair_ids
    for pair in pair_ids:
        assert "u5" not in pair


def test_200_users_latency_under_100ms(tmp_path: Path) -> None:
    """Matching 200 waiting users into Spaces completes in < 100 ms."""
    storage = Storage(db_path=str(tmp_path / "perf.db"))
    roles = ["tech", "product", "design", "business", "creative"]
    districts = ["Vera", "Vake", "Saburtalo", "Sololaki", "Mtatsminda"]
    interest_pool = ["ai", "coffee", "design", "film", "hiking", "startups", "fintech", "ceramics"]

    now = time.time()
    for i in range(200):
        storage.upsert_user(
            UserUpsertRequest(
                user_id=f"perf_{i:03d}",
                name=f"User {i}",
                intention="collaboration",
                city="Tbilisi",
                district=districts[i % len(districts)],
                languages=["en", "ka"],
                segment="entrepreneur_builder",
                availability_slots=["weekday_evening", "weekend_afternoon"],
                interests=[interest_pool[i % len(interest_pool)], interest_pool[(i + 2) % len(interest_pool)]],
                values=["curiosity", "growth", "ownership"],
                goals=["build startup", "ship mvp"],
                skills_have=[roles[i % len(roles)]],
                skills_need=[roles[(i + 1) % len(roles)]],
                primary_role=roles[i % len(roles)],
                wait_since_ts=now - (i * 60),
            )
        )

    res = run_matching_pipeline(
        storage,
        MatchSpacesRequest(city="Tbilisi", intention="collaboration", dry_run=False),
        now_ts=now,
    )
    assert res.matched_count >= 196
    assert res.duration_ms < 100.0
