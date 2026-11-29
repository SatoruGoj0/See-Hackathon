"""FastAPI microservice entrypoint for the SEE Central Matching Engine."""

from __future__ import annotations

import time
import uuid
from dataclasses import asdict
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.encoder import EncodedUserVectors, apply_time_decay, cold_start_lambda
from app.explainer import (
    build_seeguide_context,
    build_why_together_cards,
    match_partners_for_space,
)
from app.feedback import process_feedback
from app.models import (
    FeedbackRequest,
    FeedbackResponse,
    HealthResponse,
    MatchSpacesRequest,
    MatchSpacesResponse,
    PartnerVenue,
    SpaceDetailResponse,
    SpaceRecord,
    UserProfile,
    UserUpsertRequest,
)
from app.optimizer import compute_shared_ground_pct, evaluate_group, optimize_spaces
from app.retriever import retrieve_candidate_pairs
from app.scorer import PairScoreBreakdown, resolve_axis_weights, score_candidate_pairs, score_pair
from app.storage import Storage


def run_matching_pipeline(
    storage: Storage,
    req: MatchSpacesRequest,
    now_ts: Optional[float] = None,
) -> MatchSpacesResponse:
    """Execute Stages 1-4 for all waiting users matching (city, intention)."""
    t_start = time.perf_counter()
    t_now = time.time() if now_ts is None else now_ts

    waiting_users = storage.list_waiting_users(req.city, req.intention)
    if not waiting_users:
        return MatchSpacesResponse(
            city=req.city,
            intention=req.intention,
            dry_run=req.dry_run,
            matched_count=0,
            unmatched_user_ids=[],
            spaces=[],
            duration_ms=round((time.perf_counter() - t_start) * 1000.0, 3),
        )

    encoded_users = [EncodedUserVectors(u, now_ts=t_now) for u in waiting_users]

    # Stage 1: Hard filters + Top-K retrieval
    candidate_pairs, eligibility_cache, _ = retrieve_candidate_pairs(
        encoded_users, now_ts=t_now
    )

    # Stage 2: 4-axis pairwise scoring + mutual edges
    edge_weights, pair_breakdowns = score_candidate_pairs(
        encoded_users, candidate_pairs
    )

    # Stage 3: Micro-group Space optimizer (4-6 person cliques)
    groups, group_metrics_list, unmatched_indices = optimize_spaces(
        encoded_users=encoded_users,
        edge_weights=edge_weights,
        pair_breakdowns=pair_breakdowns,
        eligibility_cache=eligibility_cache,
        intention=req.intention,
        min_size=req.min_size,
        max_size=req.max_size,
        now_ts=t_now,
    )

    # Stage 4: Explainability, SEEGuide context, and B2B partner matching
    city_partners = storage.list_partners(req.city)
    formed_spaces: list[SpaceRecord] = []
    matched_user_ids: list[str] = []

    for group_indices, metrics in zip(groups, group_metrics_list):
        members = [waiting_users[idx] for idx in group_indices]
        member_ids = [m.user_id for m in members]
        matched_user_ids.extend(member_ids)

        group_pair_bds: list[PairScoreBreakdown] = []
        for pos_a in range(len(group_indices)):
            for pos_b in range(pos_a + 1, len(group_indices)):
                idx_a = group_indices[pos_a]
                idx_b = group_indices[pos_b]
                key = (idx_a, idx_b) if idx_a < idx_b else (idx_b, idx_a)
                bd = pair_breakdowns.get(key)
                if bd is None:
                    bd = score_pair(encoded_users[key[0]], encoded_users[key[1]])
                group_pair_bds.append(bd)

        cards = build_why_together_cards(
            members=members,
            pair_breakdowns=group_pair_bds,
            metrics=metrics,
            intention=req.intention,
        )
        seeguide_ctx = build_seeguide_context(
            members=members,
            cards=cards,
            intention=req.intention,
            city=req.city,
        )
        partners = match_partners_for_space(
            members=members,
            partners=city_partners,
            intention=req.intention,
            city=req.city,
            top_n=3,
        )

        space = SpaceRecord(
            space_id=f"spc_{uuid.uuid4().hex[:12]}",
            intention=req.intention,
            city=req.city,
            member_ids=member_ids,
            shared_ground_pct=compute_shared_ground_pct(metrics.raw_space_score),
            metrics={
                "avg_edge": round(metrics.avg_edge, 4),
                "min_edge": round(metrics.min_edge, 4),
                "group_balance": round(metrics.group_balance, 4),
                "reliability": round(metrics.reliability, 4),
                "raw_space_score": round(metrics.raw_space_score, 4),
            },
            why_together_cards=cards,
            seeguide_context=seeguide_ctx,
            recommended_partners=partners,
            created_at=t_now,
        )
        formed_spaces.append(space)

    if not req.dry_run and formed_spaces:
        storage.save_spaces(formed_spaces)
        storage.update_users_status(matched_user_ids, "in_space")

    unmatched_user_ids = [waiting_users[idx].user_id for idx in unmatched_indices]
    duration_ms = round((time.perf_counter() - t_start) * 1000.0, 3)

    return MatchSpacesResponse(
        city=req.city,
        intention=req.intention,
        dry_run=req.dry_run,
        matched_count=len(matched_user_ids),
        unmatched_user_ids=unmatched_user_ids,
        spaces=formed_spaces,
        duration_ms=duration_ms,
    )


def create_app(db_path: Optional[str] = None) -> FastAPI:
    """Application factory creating a configured FastAPI instance."""
    storage = Storage(db_path=db_path)

    application = FastAPI(
        title="SEE Central Matching Engine",
        description="4-Stage Hybrid Space Engine for Social Exchange Experience (Tbilisi)",
        version="1.0.0",
    )
    application.state.storage = storage

    application.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        counts = storage.get_counts()
        return HealthResponse(status="ok", **counts)

    @application.post("/api/v1/users", response_model=UserProfile)
    def upsert_user(payload: UserUpsertRequest) -> UserProfile:
        return storage.upsert_user(payload)

    @application.get("/api/v1/users/{user_id}", response_model=UserProfile)
    def get_user(user_id: str) -> UserProfile:
        user = storage.get_user(user_id)
        if user is None:
            raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
        return user

    @application.post("/api/v1/partners", response_model=PartnerVenue)
    def upsert_partner(payload: PartnerVenue) -> PartnerVenue:
        return storage.upsert_partner(payload)

    @application.get("/api/v1/partners", response_model=list[PartnerVenue])
    def list_partners(
        city: Optional[str] = Query(default=None),
    ) -> list[PartnerVenue]:
        return storage.list_partners(city=city)

    @application.post("/api/v1/spaces/match", response_model=MatchSpacesResponse)
    def match_spaces(payload: MatchSpacesRequest) -> MatchSpacesResponse:
        return run_matching_pipeline(storage, payload)

    @application.get("/api/v1/spaces/{space_id}", response_model=SpaceDetailResponse)
    def get_space(space_id: str) -> SpaceDetailResponse:
        space = storage.get_space(space_id)
        if space is None:
            raise HTTPException(status_code=404, detail=f"Space '{space_id}' not found")
        member_profiles = storage.get_users_by_ids(space.member_ids)
        return SpaceDetailResponse(
            **space.model_dump(),
            member_profiles=member_profiles,
        )

    @application.get("/api/v1/users/{user_id}/spaces", response_model=list[SpaceRecord])
    def list_user_spaces(user_id: str) -> list[SpaceRecord]:
        if storage.get_user(user_id) is None:
            raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")
        return storage.list_user_spaces(user_id)

    @application.post("/api/v1/feedback", response_model=FeedbackResponse)
    def submit_feedback(payload: FeedbackRequest) -> FeedbackResponse:
        try:
            result = process_feedback(
                storage=storage,
                user_id=payload.user_id,
                space_id=payload.space_id,
                event_type=payload.event_type,
                rating_note=payload.rating_note,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return FeedbackResponse(**result)

    @application.get("/api/v1/debug/users/{user_id}")
    def debug_user(user_id: str) -> dict[str, Any]:
        user = storage.get_user(user_id)
        if user is None:
            raise HTTPException(status_code=404, detail=f"User '{user_id}' not found")

        now_ts = time.time()
        decayed = apply_time_decay(user, now_ts=now_ts, mutate=False)
        enc = EncodedUserVectors(user, now_ts=now_ts)
        return {
            "user_id": user.user_id,
            "name": user.name,
            "intention": user.intention,
            "status": user.status,
            "reliability_score": user.reliability_score,
            "spaces_completed": user.spaces_completed,
            "cold_start_lambda": round(cold_start_lambda(user.spaces_completed), 4),
            "effective_axis_weights": resolve_axis_weights(user),
            "raw_learned_vectors": {
                "interests": user.learned_interests,
                "values": user.learned_values,
                "goals": user.learned_goals,
                "skills": user.learned_skills,
            },
            "decayed_learned_vectors": {
                "interests": decayed.learned_interests,
                "values": decayed.learned_values,
                "goals": decayed.learned_goals,
                "skills": decayed.learned_skills,
            },
            "hybrid_vectors": {
                "interests": enc.interests,
                "values": enc.values,
                "goals": enc.goals,
                "skills_have": enc.skills_have,
                "skills_need": enc.skills_need_hybrid,
            },
            "past_coparticipants": user.past_coparticipants,
        }

    @application.get("/api/v1/debug/spaces/{space_id}")
    def debug_space(space_id: str) -> dict[str, Any]:
        space = storage.get_space(space_id)
        if space is None:
            raise HTTPException(status_code=404, detail=f"Space '{space_id}' not found")

        members = storage.get_users_by_ids(space.member_ids)
        now_ts = time.time()
        encoded = [EncodedUserVectors(m, now_ts=now_ts) for m in members]
        n = len(encoded)

        edge_matrix: dict[str, dict[str, float]] = {
            m.user_id: {m2.user_id: (1.0 if m.user_id == m2.user_id else 0.0) for m2 in members}
            for m in members
        }
        edge_weights: dict[tuple[int, int], float] = {}
        pairwise_breakdowns: list[dict[str, Any]] = []

        for i in range(n):
            for j in range(i + 1, n):
                bd = score_pair(encoded[i], encoded[j])
                edge_weights[(i, j)] = bd.w_ij
                uid_i = encoded[i].user.user_id
                uid_j = encoded[j].user.user_id
                edge_matrix[uid_i][uid_j] = round(bd.w_ij, 4)
                edge_matrix[uid_j][uid_i] = round(bd.w_ij, 4)
                bd_dict = asdict(bd)
                for k, v in list(bd_dict.items()):
                    if isinstance(v, float):
                        bd_dict[k] = round(v, 4)
                pairwise_breakdowns.append(bd_dict)

        live_metrics = evaluate_group(
            list(range(n)), encoded, edge_weights, space.intention
        )

        return {
            "space_id": space.space_id,
            "intention": space.intention,
            "city": space.city,
            "member_ids": space.member_ids,
            "shared_ground_pct": space.shared_ground_pct,
            "persisted_metrics": space.metrics,
            "live_metrics": {
                "avg_edge": round(live_metrics.avg_edge, 4),
                "min_edge": round(live_metrics.min_edge, 4),
                "group_balance": round(live_metrics.group_balance, 4),
                "reliability": round(live_metrics.reliability, 4),
                "raw_space_score": round(live_metrics.raw_space_score, 4),
            },
            "edge_matrix": edge_matrix,
            "pairwise_breakdowns": pairwise_breakdowns,
        }

    return application


app = create_app()
