"""Stage 1: Hard filters and Two-Tower / Annoy-compatible Top-K candidate retrieval."""

from __future__ import annotations

import time
from typing import Optional

try:
    import numpy as np  # type: ignore
except ImportError:  # pragma: no cover
    np = None  # type: ignore

try:
    from annoy import AnnoyIndex  # type: ignore
except ImportError:  # pragma: no cover
    AnnoyIndex = None  # type: ignore

from app.encoder import EncodedUserVectors, clipped_cosine

COOLDOWN_SECONDS: float = 2_592_000.0  # 30 days
DEFAULT_TOP_K: int = 30
DIRECT_ALL_PAIRS_THRESHOLD: int = 40
ANNOY_SWITCH_THRESHOLD: int = 5_000


def is_pair_eligible(
    enc_i: EncodedUserVectors,
    enc_j: EncodedUserVectors,
    now_ts: Optional[float] = None,
) -> bool:
    """Verify all hard edge eligibility filters between two users."""
    ui = enc_i.user
    uj = enc_j.user
    if ui.user_id == uj.user_id:
        return False
    if ui.city.lower() != uj.city.lower():
        return False
    if ui.intention != uj.intention:
        return False
    if not (enc_i.language_set & enc_j.language_set):
        return False
    if uj.user_id in enc_i.blocked_set or ui.user_id in enc_j.blocked_set:
        return False

    t_now = time.time() if now_ts is None else now_ts
    last_ij = ui.past_coparticipants.get(uj.user_id)
    if last_ij is not None and (t_now - last_ij) < COOLDOWN_SECONDS:
        return False
    last_ji = uj.past_coparticipants.get(ui.user_id)
    if last_ji is not None and (t_now - last_ji) < COOLDOWN_SECONDS:
        return False

    return True


class VectorRetriever:
    """Two-Tower vector retriever with exact NumPy/Python cosine and optional Annoy backend."""

    def __init__(
        self,
        encoded_users: list[EncodedUserVectors],
        use_annoy_above: int = ANNOY_SWITCH_THRESHOLD,
    ) -> None:
        self.encoded_users = encoded_users
        self.n = len(encoded_users)
        self.backend = "python"
        self._sim_matrix: Optional[list[list[float]]] = None
        self._np_sim_matrix = None
        self._annoy_index = None
        self._vocab: dict[str, int] = {}

        if self.n == 0:
            return

        if AnnoyIndex is not None and self.n >= use_annoy_above:
            self._build_annoy()
        elif np is not None:
            self._build_numpy()
        else:
            self.backend = "python"

    def _build_vocab(self) -> dict[str, int]:
        vocab: dict[str, int] = {}
        for enc in self.encoded_users:
            for key in enc.retrieval:
                if key not in vocab:
                    vocab[key] = len(vocab)
        self._vocab = vocab
        return vocab

    def _build_numpy(self) -> None:
        vocab = self._build_vocab()
        dim = len(vocab)
        if dim == 0:
            self.backend = "numpy"
            self._np_sim_matrix = np.zeros((self.n, self.n), dtype=np.float32)
            return

        mat = np.zeros((self.n, dim), dtype=np.float32)
        for row_idx, enc in enumerate(self.encoded_users):
            norm = enc.retrieval_norm
            if norm > 0.0:
                inv_norm = 1.0 / norm
                for k, v in enc.retrieval.items():
                    mat[row_idx, vocab[k]] = v * inv_norm

        sim = mat @ mat.T
        np.clip(sim, 0.0, 1.0, out=sim)
        self._np_sim_matrix = sim
        self.backend = "numpy"

    def _build_annoy(self) -> None:  # pragma: no cover
        vocab = self._build_vocab()
        dim = max(1, len(vocab))
        idx = AnnoyIndex(dim, "angular")
        for row_idx, enc in enumerate(self.encoded_users):
            vec_dense = [0.0] * dim
            for k, v in enc.retrieval.items():
                vec_dense[vocab[k]] = v
            idx.add_item(row_idx, vec_dense)
        idx.build(16)
        self._annoy_index = idx
        self.backend = "annoy"

    def similarity(self, idx_i: int, idx_j: int) -> float:
        """Return retrieval cosine similarity between user indices idx_i and idx_j."""
        if self._np_sim_matrix is not None:
            return float(self._np_sim_matrix[idx_i, idx_j])
        if self._annoy_index is not None:  # pragma: no cover
            dist = self._annoy_index.get_distance(idx_i, idx_j)
            return max(0.0, 1.0 - (dist * dist) / 2.0)
        ei = self.encoded_users[idx_i]
        ej = self.encoded_users[idx_j]
        return clipped_cosine(
            ei.retrieval, ej.retrieval, ei.retrieval_norm, ej.retrieval_norm
        )

    def top_k_candidates(self, idx_i: int, top_k: int) -> list[int]:
        """Return candidate indices ordered by descending retrieval similarity."""
        if self._annoy_index is not None:  # pragma: no cover
            nns = self._annoy_index.get_nns_by_item(
                idx_i, min(self.n, top_k * 3 + 1), include_distances=False
            )
            return [j for j in nns if j != idx_i]

        if self._np_sim_matrix is not None:
            row = self._np_sim_matrix[idx_i]
            order = np.argsort(-row, kind="stable")
            return [int(j) for j in order if int(j) != idx_i]

        # Pure Python fallback
        scores = [
            (self.similarity(idx_i, j), j) for j in range(self.n) if j != idx_i
        ]
        scores.sort(key=lambda item: (-item[0], self.encoded_users[item[1]].user.user_id))
        return [j for _, j in scores]


def retrieve_candidate_pairs(
    encoded_users: list[EncodedUserVectors],
    top_k: int = DEFAULT_TOP_K,
    now_ts: Optional[float] = None,
) -> tuple[list[tuple[int, int]], dict[tuple[int, int], bool], str]:
    """Run Stage 1 hard filtering and Top-K retrieval.

    Returns:
        - list of candidate index pairs (i, j) with i < j
        - eligibility cache map for quick lookups
        - retriever backend name ('numpy', 'python', or 'annoy')
    """
    n = len(encoded_users)
    t_now = time.time() if now_ts is None else now_ts
    eligibility_cache: dict[tuple[int, int], bool] = {}

    def check_eligible(i: int, j: int) -> bool:
        a, b = (i, j) if i < j else (j, i)
        key = (a, b)
        cached = eligibility_cache.get(key)
        if cached is not None:
            return cached
        res = is_pair_eligible(encoded_users[a], encoded_users[b], now_ts=t_now)
        eligibility_cache[key] = res
        return res

    if n <= DIRECT_ALL_PAIRS_THRESHOLD:
        pairs: list[tuple[int, int]] = []
        for i in range(n):
            for j in range(i + 1, n):
                if check_eligible(i, j):
                    pairs.append((i, j))
        return pairs, eligibility_cache, "direct"

    retriever = VectorRetriever(encoded_users)
    candidate_set: set[tuple[int, int]] = set()
    for i in range(n):
        count = 0
        for j in retriever.top_k_candidates(i, top_k):
            if check_eligible(i, j):
                pair = (i, j) if i < j else (j, i)
                candidate_set.add(pair)
                count += 1
                if count >= top_k:
                    break

    return sorted(candidate_set), eligibility_cache, retriever.backend
