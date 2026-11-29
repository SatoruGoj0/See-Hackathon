"""Business logic. Routes stay thin and call these.

  membership.py   is_member(): the SPEC §4 membership rule (checked on connect and every request)
  messages.py     send / soft delete / reply; history with keyset pagination on (created_at, id)
  rooms.py        internal room creation (HMAC, idempotent) and room read models

Later batches: reactions.py (Phase 5), ai_agent.py (Phase 6, plugs into rooms.JobQueue and
messages.MessageHooks), receipts.py (post-MVP).
"""
