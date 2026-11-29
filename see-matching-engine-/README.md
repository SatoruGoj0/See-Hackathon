# SEE (Social Exchange Experience) — Central Matching Engine

Production microservice implementing the **4-Stage Hybrid Space Engine** for Tbilisi, Georgia: forming private, intention-driven micro-groups (**Spaces**) of 4–6 compatible people, generating structured UI explainability & **SEEGuide** context, matching **B2B Partners**, and adapting online from real-time feedback.

## Architecture Overview

1. **Stage 1 — Hard Filters & Candidate Retrieval (`app/retriever.py`)**: Enforces city, intention, shared language, blocklist, and 30-day co-participant cooldowns; performs Top-K ($K=30$) Two-Tower retrieval using exact NumPy/Python cosine (with optional `annoy` backend for $\ge 5{,}000$ users).
2. **Stage 2 — 4-Axis Pairwise Scoring (`app/scorer.py`)**: Computes explicit feature-cross scores (`Interests`, `Values & Social Style`, `Goals`, directional `Skills Synergy`) + availability overlap bonus, combined into asymmetric directional utilities and a geometric-mean mutual edge weight $W_{ij}$.
3. **Stage 3 — Micro-Group Space Optimizer (`app/optimizer.py`)**: Partitions waiting users into disjoint 4–6 person cliques maximizing $\text{SpaceScore}(G)$ (average chemistry, anti-"fifth-wheel" `MinEdge` floor, role/energy `GroupBalance`, and `Reliability`), using priority seeding, stranding-aware greedy expansion, and local swap passes.
4. **Stage 4 — Explainability, SEEGuide & B2B Partners (`app/explainer.py`)**: Builds 4 UI `why_together_cards`, deterministic `seeguide_context`, and top-3 B2B venue/experience recommendations.
5. **Stage 5 — Real-Time Online Feedback (`app/feedback.py`)**: Applies 14-day exponential half-life decay, updates `learned_*` maps toward group centroids, adjusts `reliability_score`, tracks `spaces_completed`, and nudges personal axis weights.

## Local Setup & Run

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Seed 24 Tbilisi users + 8 B2B partners
python seed.py

# Start FastAPI server
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

## Run Tests

```bash
pytest -v
```

## Demo `curl` Commands

```bash
# 1. Health check
curl -s http://localhost:8000/health | jq

# 2. List Tbilisi B2B partners
curl -s "http://localhost:8000/api/v1/partners?city=Tbilisi" | jq

# 3. Match waiting collaboration users into 4-6 person Spaces
curl -s -X POST http://localhost:8000/api/v1/spaces/match \
  -H "Content-Type: application/json" \
  -d '{"city": "Tbilisi", "intention": "collaboration", "min_size": 4, "max_size": 6, "dry_run": false}' | jq

# 4. Match waiting friendship users
curl -s -X POST http://localhost:8000/api/v1/spaces/match \
  -H "Content-Type: application/json" \
  -d '{"city": "Tbilisi", "intention": "friendship", "min_size": 4, "max_size": 6, "dry_run": false}' | jq

# 5. Inspect full UI payload for a Space
curl -s http://localhost:8000/api/v1/spaces/<space_id> | jq

# 6. Submit partner check-in feedback
curl -s -X POST http://localhost:8000/api/v1/feedback \
  -H "Content-Type: application/json" \
  -d '{"user_id": "u_col_01", "space_id": "<space_id>", "event_type": "partner_checkin"}' | jq

# 7. Inspect internal debug matrices & learned vectors
curl -s http://localhost:8000/api/v1/debug/spaces/<space_id> | jq
curl -s http://localhost:8000/api/v1/debug/users/u_col_01 | jq
```

## Docker

```bash
docker build -t see-matching-engine .
docker run -p 8000:8000 -v see_data:/data see-matching-engine
```
