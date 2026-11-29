"""WebSocket load test (SPEC §10, Phase 7): N concurrent sockets in one room, each sending a few
messages, measuring ACK latency and fan-out.

    pip install websockets
    python scripts/loadtest.py --url wss://chat.example.com --room <room_id> \
        --tokens tokens.txt --sockets 200 --messages 3

tokens.txt has one JWT per line for room members (sockets reuse them round-robin). Message text
is synthetic ("load <n>"); point this at a test room, never a real one. Tokens are not printed.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time
import uuid
from pathlib import Path

import websockets


async def client(url: str, token: str, messages: int, pause: float, out: dict) -> None:
    try:
        async with websockets.connect(f"{url}?token={token}", max_size=2**20) as ws:
            ready = json.loads(await ws.recv())
            if ready.get("type") != "ready":
                out["refused"] += 1
                return
            out["connected"] += 1
            pending: dict[str, float] = {}
            for i in range(messages):
                cid = str(uuid.uuid4())
                pending[cid] = time.perf_counter()
                await ws.send(json.dumps(
                    {"type": "message.send", "client_msg_id": cid, "text": f"load {i}"}
                ))
                await asyncio.sleep(pause)
            deadline = time.perf_counter() + 30
            while pending and time.perf_counter() < deadline:
                frame = json.loads(await asyncio.wait_for(ws.recv(), 30))
                if frame.get("type") == "message.new":
                    out["received"] += 1
                elif frame.get("type") == "ack":
                    sent = pending.pop(frame["client_msg_id"], None)
                    if sent is not None:
                        out["acks"].append(time.perf_counter() - sent)
                    if "error" in frame:
                        out["errors"] += 1
                elif frame.get("type") == "ping":
                    await ws.send(json.dumps({"type": "pong"}))
    except Exception as exc:  # noqa: BLE001 - count, don't crash the run
        out["failed"] += 1
        out["fail_types"].add(type(exc).__name__)


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True, help="base, e.g. wss://chat.example.com")
    ap.add_argument("--room", required=True)
    ap.add_argument("--tokens", required=True)
    ap.add_argument("--sockets", type=int, default=200)
    ap.add_argument("--messages", type=int, default=3)
    ap.add_argument("--pause", type=float, default=1.5, help="seconds between sends (rate limit)")
    args = ap.parse_args()

    tokens = [t.strip() for t in Path(args.tokens).read_text("utf-8").splitlines() if t.strip()]
    url = f"{args.url.rstrip('/')}/ws/rooms/{args.room}"
    out = {"connected": 0, "refused": 0, "failed": 0, "errors": 0, "received": 0,
           "acks": [], "fail_types": set()}
    t0 = time.perf_counter()
    await asyncio.gather(*(
        client(url, tokens[i % len(tokens)], args.messages, args.pause, out)
        for i in range(args.sockets)
    ))
    acks = sorted(out["acks"])
    print(f"sockets={args.sockets} connected={out['connected']} refused={out['refused']} "
          f"failed={out['failed']} {sorted(out['fail_types'])}")
    print(f"acks={len(acks)} ack_errors={out['errors']} broadcasts_received={out['received']} "
          f"elapsed={time.perf_counter() - t0:.1f}s")
    if acks:
        p95 = acks[int(len(acks) * 0.95) - 1]
        print(f"ack latency ms: median={statistics.median(acks) * 1000:.0f} "
              f"p95={p95 * 1000:.0f} max={acks[-1] * 1000:.0f}")


if __name__ == "__main__":
    asyncio.run(main())
