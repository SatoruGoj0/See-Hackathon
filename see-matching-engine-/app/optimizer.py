"""Stage 3: 4-6 person micro-group Space optimizer with fairness and local swaps."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Optional

from app.encoder import EncodedUserVectors
from app.models import IntentionType
from app.retriever import is_pair_eligible
from app.scorer import PairScoreBreakdown, score_pair

_LOG_MIN_DENOM = {k: math.log(min(k, 5)) for k in range(2, 7)}
_EDGE_COUNT = {k: k * (k - 1) // 2 for k in range(2, 7)}


@dataclass(frozen=True, slots=True)
class GroupMetrics:
    """Evaluated Space objective components for a candidate group G."""

    avg_edge: float
    min_edge: float
    group_balance: float
    reliability: float
    raw_space_score: float


def clamp(val: float, low: float, high: float) -> float:
    return max(low, min(high, val))


def can_partition_sizes(n: int, min_size: int, max_size: int) -> bool:
    """Return True if n users can be cleanly partitioned into groups of [min_size, max_size]."""
    if n == 0:
        return True
    if n < min_size:
        return False
    dp = [False] * (n + 1)
    dp[0] = True
    for total in range(min_size, n + 1):
        for size in range(min_size, max_size + 1):
            if total >= size and dp[total - size]:
                dp[total] = True
                break
    return dp[n]


def compute_shared_ground_pct(raw_space_score: float) -> int:
    """Calibrate raw SpaceScore(G) into integer display score in [60, 99]."""
    return int(clamp(round(55.0 + 45.0 * raw_space_score), 60, 99))


def evaluate_group(
    member_indices: list[int],
    encoded_users: list[EncodedUserVectors],
    edge_weights: dict[tuple[int, int], float],
    intention: IntentionType,
) -> GroupMetrics:
    """Compute SpaceScore(G) and its 4 sub-metrics for a candidate group."""
    k = len(member_indices)
    if k < 2:
        return GroupMetrics(0.0, 0.0, 0.0, 0.0, 0.0)

    edge_sum = 0.0
    edge_count = 0
    min_edge = 1.0

    for idx_a in range(k):
        u_a = member_indices[idx_a]
        for idx_b in range(idx_a + 1, k):
            u_b = member_indices[idx_b]
            key = (u_a, u_b) if u_a < u_b else (u_b, u_a)
            w = edge_weights.get(key, 0.0)
            edge_sum += w
            if w < min_edge:
                min_edge = w
            edge_count += 1

    avg_edge = edge_sum / edge_count if edge_count > 0 else 0.0

    if intention == "collaboration":
        role_counts: dict[str, int] = {}
        for idx in member_indices:
            role = encoded_users[idx].user.primary_role.strip().lower() or "general"
            role_counts[role] = role_counts.get(role, 0) + 1

        denom = _LOG_MIN_DENOM.get(k) or math.log(min(k, 5))
        if denom > 0.0:
            entropy = 0.0
            for cnt in role_counts.values():
                p = cnt / k
                entropy -= p * math.log(p)
            h_role = entropy / denom
        else:
            h_role = 0.0

        dup_penalty = sum(
            0.20 * (cnt - 2) for cnt in role_counts.values() if cnt > 2
        )
        group_balance = clamp(h_role - dup_penalty, 0.0, 1.0)
    else:
        extraversions = [
            encoded_users[idx].user.social_style.get("extraversion", 0.5)
            for idx in member_indices
        ]
        mu_ext = sum(extraversions) / k
        sigma_ext = math.sqrt(sum((e - mu_ext) ** 2 for e in extraversions) / k)
        s_energy = max(
            0.0,
            1.0
            - 1.6 * abs(mu_ext - 0.55)
            - 1.2 * max(0.0, 0.10 - sigma_ext),
        )
        segments = {encoded_users[idx].user.segment for idx in member_indices}
        all_open = all(
            encoded_users[idx].user.open_to_cultural_mix for idx in member_indices
        )
        mix_bonus = 0.15 if (len(segments) >= 2 and all_open) else 0.0
        group_balance = clamp(0.85 * s_energy + mix_bonus, 0.0, 1.0)

    rels = [encoded_users[idx].user.reliability_score for idx in member_indices]
    avg_rel = sum(rels) / k
    anchors = sum(1 for r in rels if r >= 0.70)
    rel_penalty = 0.15 if anchors < 2 else 0.0
    reliability = clamp(avg_rel - rel_penalty, 0.0, 1.0)

    raw_score = (
        0.42 * avg_edge
        + 0.23 * min_edge
        + 0.25 * group_balance
        + 0.10 * reliability
    )

    return GroupMetrics(
        avg_edge=avg_edge,
        min_edge=min_edge,
        group_balance=group_balance,
        reliability=reliability,
        raw_space_score=raw_score,
    )


def optimize_spaces(
    encoded_users: list[EncodedUserVectors],
    edge_weights: dict[tuple[int, int], float],
    pair_breakdowns: dict[tuple[int, int], PairScoreBreakdown],
    eligibility_cache: dict[tuple[int, int], bool],
    intention: IntentionType,
    min_size: int = 4,
    max_size: int = 6,
    now_ts: Optional[float] = None,
) -> tuple[list[list[int]], list[GroupMetrics], list[int]]:
    """Form disjoint 4-6 person Spaces via priority seeding, greedy expansion, and swaps."""
    n = len(encoded_users)
    if n < min_size:
        return [], [], list(range(n))

    t_now = time.time() if now_ts is None else now_ts
    is_collab = intention == "collaboration"

    # Pre-extract flat primitive arrays for fast inner-loop evaluation
    role_map: dict[str, int] = {}
    role_ids: list[int] = []
    exts: list[float] = []
    segs: list[str] = []
    open_mix: list[bool] = []
    rels: list[float] = []
    wait_hours: list[float] = []
    user_ids: list[str] = []

    for enc in encoded_users:
        u = enc.user
        r_str = u.primary_role.strip().lower() or "general"
        r_id = role_map.get(r_str)
        if r_id is None:
            r_id = len(role_map)
            role_map[r_str] = r_id
        role_ids.append(r_id)
        exts.append(u.social_style.get("extraversion", 0.5))
        segs.append(u.segment)
        open_mix.append(u.open_to_cultural_mix)
        rels.append(u.reliability_score)
        wait_hours.append(max(0.0, (t_now - u.wait_since_ts) / 3600.0))
        user_ids.append(u.user_id)

    num_roles = max(1, len(role_map))
    adj: list[dict[int, float]] = [{} for _ in range(n)]
    for (a, b), w in edge_weights.items():
        if w > 0.0:
            adj[a][b] = w
            adj[b][a] = w

    # Precompute -p*ln(p) table for group sizes 2..6
    plogp_table: dict[int, list[float]] = {}
    for k_val in range(2, max_size + 1):
        denom = _LOG_MIN_DENOM.get(k_val) or math.log(min(k_val, 5))
        plogp_table[k_val] = [
            0.0 if c == 0 else -(c / k_val) * math.log(c / k_val) / denom
            for c in range(k_val + 1)
        ]

    def fast_raw_score(members: list[int]) -> float:
        k = len(members)
        edge_sum = 0.0
        min_edge = 1.0
        for a_i in range(k - 1):
            adj_ua = adj[members[a_i]]
            for b_i in range(a_i + 1, k):
                w = adj_ua.get(members[b_i], 0.0)
                edge_sum += w
                if w < min_edge:
                    min_edge = w
        avg_edge = edge_sum / _EDGE_COUNT[k]

        if is_collab:
            counts = [0] * num_roles
            for idx in members:
                counts[role_ids[idx]] += 1
            table = plogp_table[k]
            gb = 0.0
            dup_pen = 0.0
            for c in counts:
                if c > 0:
                    gb += table[c]
                    if c > 2:
                        dup_pen += 0.20 * (c - 2)
            gb -= dup_pen
            if gb < 0.0:
                gb = 0.0
            elif gb > 1.0:
                gb = 1.0
        else:
            mu = sum(exts[idx] for idx in members) / k
            var = sum((exts[idx] - mu) ** 2 for idx in members) / k
            sigma = math.sqrt(var)
            s_energy = 1.0 - 1.6 * abs(mu - 0.55) - 1.2 * max(0.0, 0.10 - sigma)
            if s_energy < 0.0:
                s_energy = 0.0
            first_seg = segs[members[0]]
            has_mix = False
            all_open = True
            for idx in members:
                if segs[idx] != first_seg:
                    has_mix = True
                if not open_mix[idx]:
                    all_open = False
                    break
            gb = 0.85 * s_energy + (0.15 if (has_mix and all_open) else 0.0)
            if gb > 1.0:
                gb = 1.0

        rel_sum = 0.0
        anchors = 0
        for idx in members:
            r = rels[idx]
            rel_sum += r
            if r >= 0.70:
                anchors += 1
        rel = (rel_sum / k) - (0.15 if anchors < 2 else 0.0)
        if rel < 0.0:
            rel = 0.0
        elif rel > 1.0:
            rel = 1.0

        return 0.42 * avg_edge + 0.23 * min_edge + 0.25 * gb + 0.10 * rel

    def fast_eval_with_candidate(group: list[int], cand: int) -> float:
        """Incremental O(k) score evaluation for group + [cand]."""
        k_old = len(group)
        k = k_old + 1
        base_sum = 0.0
        base_min = 1.0
        for a_i in range(k_old):
            ua = group[a_i]
            adj_ua = adj[ua]
            w_c = adj_ua.get(cand, 0.0)
            base_sum += w_c
            if w_c < base_min:
                base_min = w_c
            for b_i in range(a_i + 1, k_old):
                w = adj_ua.get(group[b_i], 0.0)
                base_sum += w
                if w < base_min:
                    base_min = w
        avg_edge = base_sum / _EDGE_COUNT[k]

        if is_collab:
            counts = [0] * num_roles
            for idx in group:
                counts[role_ids[idx]] += 1
            counts[role_ids[cand]] += 1
            table = plogp_table[k]
            gb = 0.0
            dup_pen = 0.0
            for c in counts:
                if c > 0:
                    gb += table[c]
                    if c > 2:
                        dup_pen += 0.20 * (c - 2)
            gb -= dup_pen
            if gb < 0.0:
                gb = 0.0
            elif gb > 1.0:
                gb = 1.0
        else:
            mu = (sum(exts[idx] for idx in group) + exts[cand]) / k
            var = (sum((exts[idx] - mu) ** 2 for idx in group) + (exts[cand] - mu) ** 2) / k
            sigma = math.sqrt(var)
            s_energy = 1.0 - 1.6 * abs(mu - 0.55) - 1.2 * max(0.0, 0.10 - sigma)
            if s_energy < 0.0:
                s_energy = 0.0
            first_seg = segs[group[0]]
            has_mix = segs[cand] != first_seg
            all_open = open_mix[cand]
            if all_open:
                for idx in group:
                    if segs[idx] != first_seg:
                        has_mix = True
                    if not open_mix[idx]:
                        all_open = False
                        break
            gb = 0.85 * s_energy + (0.15 if (has_mix and all_open) else 0.0)
            if gb > 1.0:
                gb = 1.0

        rel_sum = rels[cand]
        anchors = 1 if rels[cand] >= 0.70 else 0
        for idx in group:
            r = rels[idx]
            rel_sum += r
            if r >= 0.70:
                anchors += 1
        rel = (rel_sum / k) - (0.15 if anchors < 2 else 0.0)
        if rel < 0.0:
            rel = 0.0
        elif rel > 1.0:
            rel = 1.0

        return 0.42 * avg_edge + 0.23 * base_min + 0.25 * gb + 0.10 * rel

    def ensure_eligible_edge(i: int, j: int) -> float:
        a, b = (i, j) if i < j else (j, i)
        key = (a, b)
        w = edge_weights.get(key)
        if w is not None:
            return w
        elig = eligibility_cache.get(key)
        if elig is None:
            elig = is_pair_eligible(encoded_users[a], encoded_users[b], now_ts=t_now)
            eligibility_cache[key] = elig
        if not elig:
            return 0.0
        bd = score_pair(encoded_users[a], encoded_users[b])
        edge_weights[key] = bd.w_ij
        pair_breakdowns[key] = bd
        adj[a][b] = bd.w_ij
        adj[b][a] = bd.w_ij
        return bd.w_ij

    def has_all_positive_edges(candidate: int, group: list[int], lazy: bool = False) -> bool:
        if not lazy:
            cand_adj = adj[candidate]
            for member in group:
                if member not in cand_adj:
                    return False
            return True
        for member in group:
            if ensure_eligible_edge(candidate, member) <= 0.0:
                return False
        return True

    unassigned: set[int] = set(range(n))
    unmatchable: set[int] = set()
    groups: list[list[int]] = []

    # Step 1 & 2: Priority Seeding + Greedy Expansion
    while len(unassigned) >= min_size:
        best_seed: Optional[int] = None
        best_seed_priority = float("inf")

        for u in unassigned:
            if u in unmatchable:
                continue
            adj_u = adj[u]
            weights_u = [w for v, w in adj_u.items() if v in unassigned]
            if len(weights_u) <= 5:
                degree_score = sum(weights_u)
            else:
                weights_u.sort(reverse=True)
                degree_score = sum(weights_u[:5])
            priority = degree_score - 0.05 * wait_hours[u]
            if priority < best_seed_priority or (
                priority == best_seed_priority
                and best_seed is not None
                and user_ids[u] < user_ids[best_seed]
            ):
                best_seed_priority = priority
                best_seed = u

        if best_seed is None:
            break

        if sum(1 for v in adj[best_seed] if v in unassigned) < min_size - 1:
            for v in unassigned:
                if v != best_seed and v not in adj[best_seed]:
                    ensure_eligible_edge(best_seed, v)

        group: list[int] = [best_seed]
        unassigned.remove(best_seed)

        failed_min = False
        while len(group) < min_size:
            best_cand: Optional[int] = None
            best_score = -1.0

            pool = set(adj[group[0]].keys()) & unassigned
            for m in group[1:]:
                pool &= adj[m].keys()

            use_lazy = False
            if not pool:
                pool = unassigned
                use_lazy = True

            for cand in pool:
                if use_lazy and not has_all_positive_edges(cand, group, lazy=True):
                    continue
                score = fast_eval_with_candidate(group, cand)
                if score > best_score:
                    best_score = score
                    best_cand = cand

            if best_cand is None and not use_lazy:
                for cand in unassigned:
                    if not has_all_positive_edges(cand, group, lazy=True):
                        continue
                    score = fast_eval_with_candidate(group, cand)
                    if score > best_score:
                        best_score = score
                        best_cand = cand

            if best_cand is None:
                failed_min = True
                break

            group.append(best_cand)
            unassigned.remove(best_cand)

        if failed_min:
            for member in group:
                unassigned.add(member)
            unmatchable.add(best_seed)
            if len(unassigned - unmatchable) < min_size:
                break
            continue

        # Optional expansion up to max_size (slots 5 and 6)
        current_score = fast_raw_score(group)
        while len(group) < max_size and len(unassigned) > 0:
            rem_now = len(unassigned)
            rem_after = rem_now - 1

            if rem_now >= min_size:
                if can_partition_sizes(rem_now, min_size, max_size) and not can_partition_sizes(
                    rem_after, min_size, max_size
                ):
                    break

            pool = set(adj[group[0]].keys()) & unassigned
            for m in group[1:]:
                pool &= adj[m].keys()

            use_lazy_extra = False
            if not pool and rem_now < min_size:
                pool = unassigned
                use_lazy_extra = True

            if not pool:
                break

            best_extra: Optional[int] = None
            best_extra_score = -1.0
            for cand in pool:
                if use_lazy_extra and not has_all_positive_edges(cand, group, lazy=True):
                    continue
                s = fast_eval_with_candidate(group, cand)
                if s > best_extra_score:
                    best_extra_score = s
                    best_extra = cand

            if best_extra is None or best_extra_score < current_score - 0.03:
                break

            group.append(best_extra)
            unassigned.remove(best_extra)
            current_score = best_extra_score

        groups.append(group)

    # Anti-"Fifth-Wheel" safeguard for oversized groups (> min_size)
    for g in groups:
        while len(g) > min_size:
            cur_s = fast_raw_score(g)
            best_drop_pos: Optional[int] = None
            best_drop_score = cur_s + 0.03
            for pos in range(len(g)):
                sub = [g[i] for i in range(len(g)) if i != pos]
                sub_s = fast_raw_score(sub)
                if sub_s > best_drop_score:
                    best_drop_score = sub_s
                    best_drop_pos = pos
            if best_drop_pos is None:
                break
            dropped = g.pop(best_drop_pos)
            unassigned.add(dropped)

    # Step 3: Local Swap Optimization (up to 3 passes)
    if len(groups) >= 2:
        group_scores = [fast_raw_score(g) for g in groups]
        num_groups = len(groups)

        for _ in range(3):
            swapped_any = False
            for a_idx in range(num_groups):
                ga = groups[a_idx]
                len_a_minus_1 = len(ga) - 1

                for b_idx in range(a_idx + 1, num_groups):
                    gb = groups[b_idx]
                    len_b_minus_1 = len(gb) - 1

                    # Fast pre-filter avoiding set allocations
                    cand_u: list[tuple[int, int]] = []
                    for pos_u, u in enumerate(ga):
                        adj_u = adj[u]
                        cnt = 0
                        for y in gb:
                            if y in adj_u:
                                cnt += 1
                        if cnt >= len_b_minus_1:
                            cand_u.append((pos_u, u))
                    if not cand_u:
                        continue

                    cand_v: list[tuple[int, int]] = []
                    for pos_v, v in enumerate(gb):
                        adj_v = adj[v]
                        cnt = 0
                        for x in ga:
                            if x in adj_v:
                                cnt += 1
                        if cnt >= len_a_minus_1:
                            cand_v.append((pos_v, v))
                    if not cand_v:
                        continue

                    base_sum = group_scores[a_idx] + group_scores[b_idx]
                    best_swap: Optional[tuple[int, int, float, float, float]] = None

                    for pos_u, u in cand_u:
                        adj_u = adj[u]
                        for pos_v, v in cand_v:
                            adj_v = adj[v]
                            ok_a = True
                            for x in ga:
                                if x != u and x not in adj_v:
                                    ok_a = False
                                    break
                            if not ok_a:
                                continue

                            ok_b = True
                            for y in gb:
                                if y != v and y not in adj_u:
                                    ok_b = False
                                    break
                            if not ok_b:
                                continue

                            ga[pos_u] = v
                            gb[pos_v] = u
                            sa = fast_raw_score(ga)
                            sb = fast_raw_score(gb)
                            ga[pos_u] = u
                            gb[pos_v] = v

                            new_sum = sa + sb
                            if new_sum > base_sum + 0.005:
                                if best_swap is None or new_sum > best_swap[4]:
                                    best_swap = (pos_u, pos_v, sa, sb, new_sum)

                    if best_swap is not None:
                        pos_u, pos_v, sa, sb, _ = best_swap
                        u = ga[pos_u]
                        v = gb[pos_v]
                        ga[pos_u] = v
                        gb[pos_v] = u
                        group_scores[a_idx] = sa
                        group_scores[b_idx] = sb
                        swapped_any = True

            if not swapped_any:
                break

    group_metrics = [
        evaluate_group(g, encoded_users, edge_weights, intention) for g in groups
    ]
    matched = {idx for g in groups for idx in g}
    unmatched_indices = sorted(i for i in range(n) if i not in matched)
    return groups, group_metrics, unmatched_indices
