"""Pydantic v2 data models and API schemas for the SEE Matching Engine."""

from __future__ import annotations

import time
from typing import Any, Literal, Optional
from pydantic import BaseModel, Field, field_validator


IntentionType = Literal["friendship", "collaboration"]
UserStatus = Literal["waiting", "in_space", "inactive"]
UserSegment = Literal[
    "georgian_student",
    "international_student",
    "entrepreneur_builder",
    "creative_pro",
]
PartnerType = Literal["meeting", "experience"]
PriceTier = Literal["budget", "moderate", "premium"]
FeedbackEventType = Literal[
    "message_sent",
    "meetup_rsvp",
    "partner_checkin",
    "space_rating_positive",
    "space_rating_negative",
    "no_show",
]

DEFAULT_SOCIAL_STYLE: dict[str, float] = {
    "extraversion": 0.5,
    "depth": 0.5,
    "pace": 0.5,
}


def _normalize_social_style(value: dict[str, float]) -> dict[str, float]:
    normalized = dict(DEFAULT_SOCIAL_STYLE)
    for key in ("extraversion", "depth", "pace"):
        if key in value:
            v = float(value[key])
            if not 0.0 <= v <= 1.0:
                raise ValueError(f"social_style['{key}'] must be between 0.0 and 1.0")
            normalized[key] = v
    return normalized


class UserProfile(BaseModel):
    """Full user profile combining TorchRec sparse/dense features and LightFM online state."""

    user_id: str
    name: str
    avatar_url: Optional[str] = None
    intention: IntentionType
    status: UserStatus = "waiting"

    # Hard Context
    city: str = "Tbilisi"
    district: str
    languages: list[str] = Field(min_length=1)
    segment: UserSegment
    open_to_cultural_mix: bool = True
    availability_slots: list[str] = Field(default_factory=list)

    # Sparse Identity Axes
    interests: list[str] = Field(default_factory=list)
    values: list[str] = Field(default_factory=list)
    goals: list[str] = Field(default_factory=list)
    skills_have: list[str] = Field(default_factory=list)
    skills_need: list[str] = Field(default_factory=list)
    primary_role: str = "general"

    # Dense Features
    social_style: dict[str, float] = Field(
        default_factory=lambda: dict(DEFAULT_SOCIAL_STYLE)
    )
    reliability_score: float = Field(default=0.75, ge=0.1, le=1.0)
    wait_since_ts: float = Field(default_factory=time.time)

    # Behavioral Online State (LightFM Pattern)
    spaces_completed: int = Field(default=0, ge=0)
    axis_weights_override: Optional[dict[str, float]] = None
    learned_interests: dict[str, float] = Field(default_factory=dict)
    learned_values: dict[str, float] = Field(default_factory=dict)
    learned_goals: dict[str, float] = Field(default_factory=dict)
    learned_skills: dict[str, float] = Field(default_factory=dict)
    past_coparticipants: dict[str, float] = Field(default_factory=dict)
    blocked_users: list[str] = Field(default_factory=list)
    last_signal_ts: float = Field(default_factory=time.time)

    @field_validator("social_style")
    @classmethod
    def validate_social_style(cls, v: dict[str, float]) -> dict[str, float]:
        return _normalize_social_style(v)


class UserUpsertRequest(BaseModel):
    """Create or update request for a user profile.

    Online behavioral fields are optional on edit; existing persisted values are
    preserved when updating an existing user_id.
    """

    user_id: str
    name: str
    avatar_url: Optional[str] = None
    intention: IntentionType
    status: UserStatus = "waiting"

    city: str = "Tbilisi"
    district: str
    languages: list[str] = Field(min_length=1)
    segment: UserSegment
    open_to_cultural_mix: bool = True
    availability_slots: list[str] = Field(default_factory=list)

    interests: list[str] = Field(default_factory=list)
    values: list[str] = Field(default_factory=list)
    goals: list[str] = Field(default_factory=list)
    skills_have: list[str] = Field(default_factory=list)
    skills_need: list[str] = Field(default_factory=list)
    primary_role: str = "general"

    social_style: dict[str, float] = Field(
        default_factory=lambda: dict(DEFAULT_SOCIAL_STYLE)
    )
    reliability_score: Optional[float] = Field(default=None, ge=0.1, le=1.0)
    wait_since_ts: Optional[float] = None

    spaces_completed: Optional[int] = Field(default=None, ge=0)
    axis_weights_override: Optional[dict[str, float]] = None
    learned_interests: Optional[dict[str, float]] = None
    learned_values: Optional[dict[str, float]] = None
    learned_goals: Optional[dict[str, float]] = None
    learned_skills: Optional[dict[str, float]] = None
    past_coparticipants: Optional[dict[str, float]] = None
    blocked_users: Optional[list[str]] = None
    last_signal_ts: Optional[float] = None

    @field_validator("social_style")
    @classmethod
    def validate_social_style(cls, v: dict[str, float]) -> dict[str, float]:
        return _normalize_social_style(v)


class PartnerVenue(BaseModel):
    """Tbilisi B2B partner venue or experience."""

    partner_id: str
    name: str
    partner_type: PartnerType
    city: str = "Tbilisi"
    district: str
    tags: list[str] = Field(default_factory=list)
    supported_intentions: list[IntentionType] = Field(min_length=1)
    min_group_size: int = Field(default=4, ge=2)
    max_group_size: int = Field(default=6, ge=2)
    price_tier: PriceTier = "moderate"
    is_pilot_partner: bool = False
    address: str


class SpaceRecord(BaseModel):
    """Persisted Space record with explainability, SEEGuide context, and B2B venues."""

    space_id: str
    intention: IntentionType
    city: str
    member_ids: list[str] = Field(min_length=2, max_length=6)
    shared_ground_pct: int = Field(ge=60, le=99)
    metrics: dict[str, float]
    why_together_cards: list[dict[str, Any]]
    seeguide_context: dict[str, Any]
    recommended_partners: list[dict[str, Any]]
    created_at: float = Field(default_factory=time.time)


class SpaceDetailResponse(SpaceRecord):
    """UI-ready Space payload including embedded member profiles."""

    member_profiles: list[UserProfile]


class MatchSpacesRequest(BaseModel):
    """Request payload for running the 4-stage Space matching pipeline."""

    city: str = "Tbilisi"
    intention: IntentionType
    min_size: int = Field(default=4, ge=2, le=6)
    max_size: int = Field(default=6, ge=2, le=6)
    dry_run: bool = False

    @field_validator("max_size")
    @classmethod
    def validate_sizes(cls, v: int, info: Any) -> int:
        min_size = info.data.get("min_size", 4)
        if v < min_size:
            raise ValueError("max_size must be >= min_size")
        return v


class MatchSpacesResponse(BaseModel):
    """Response payload after matching waiting users into Spaces."""

    city: str
    intention: IntentionType
    dry_run: bool
    matched_count: int
    unmatched_user_ids: list[str]
    spaces: list[SpaceRecord]
    duration_ms: float


class FeedbackRequest(BaseModel):
    """Real-time interaction or outcome signal for Stage 5 updates."""

    user_id: str
    space_id: str
    event_type: FeedbackEventType
    rating_note: Optional[str] = None


class FeedbackResponse(BaseModel):
    """Summary of Stage 5 online state updates."""

    user_id: str
    space_id: str
    event_type: FeedbackEventType
    applied: bool
    reliability_score: float
    spaces_completed: int
    axis_weights_override: Optional[dict[str, float]] = None
    top_learned_preferences: dict[str, list[dict[str, Any]]]


class HealthResponse(BaseModel):
    """Service health and pool summary."""

    status: str
    users_count: int
    waiting_count: int
    spaces_count: int
    partners_count: int
