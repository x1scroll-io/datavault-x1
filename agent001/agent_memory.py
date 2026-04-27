#!/usr/bin/env python3
"""
AGENT 001 Protocol — On-Chain Agent Memory SDK
Gives any AI agent persistent memory via X1 on-chain storage.
No Alzheimer's. No data loss. No corporate server.

Session End  → compress state → write to X1
Session Start → load index → decode on demand → full continuity

Author: x1scroll.io
"""

import json
import os
import sys
import hashlib
import urllib.request
from datetime import datetime

# Add codec to path
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'onchain-compress', 'onchain-compress', 'client'))
from codec import encode_for_chain, decode_from_chain

RPC = "https://rpc.mainnet.x1.xyz"
AGENT001_DIR = os.path.expanduser("~/.agent001")
INDEX_FILE = os.path.join(AGENT001_DIR, "index.json")
CHUNKS_DIR = os.path.join(AGENT001_DIR, "chunks")

os.makedirs(AGENT001_DIR, exist_ok=True)
os.makedirs(CHUNKS_DIR, exist_ok=True)


# ── INDEX ──────────────────────────────────────────────────────

def load_index() -> dict:
    """Load the agent memory index — lightweight, always in context"""
    if os.path.exists(INDEX_FILE):
        with open(INDEX_FILE) as f:
            return json.load(f)
    return {
        "agent_id": "frankie-five",
        "created": datetime.now().isoformat(),
        "chunks": [],
        "total_sessions": 0,
        "last_session": None,
    }

def save_index(index: dict):
    with open(INDEX_FILE, "w") as f:
        json.dump(index, f, indent=2)


# ── MEMORY CHUNK ───────────────────────────────────────────────

def create_chunk(content: str, chunk_type: str, tags: list) -> dict:
    """
    Create a memory chunk from content.
    chunk_type: "session" | "decision" | "build" | "context" | "relationship"
    """
    chunk_id = hashlib.sha256(f"{datetime.now().isoformat()}{content[:50]}".encode()).hexdigest()[:16]
    
    chunk = {
        "id": chunk_id,
        "type": chunk_type,
        "tags": tags,
        "timestamp": datetime.now().isoformat(),
        "size_bytes": len(content.encode()),
        "content_preview": content[:100] + "..." if len(content) > 100 else content,
        "on_chain": False,
        "store_id": None,
        "payload": None,
    }
    
    return chunk, content


def encode_chunk(content: str, num_segments: int = 32) -> dict:
    """Encode a memory chunk for on-chain storage"""
    data = content.encode('utf-8')
    payload = encode_for_chain(data, num_segments)
    return payload


def decode_chunk(chunk_id: str) -> str:
    """Decode a memory chunk from local cache (on-chain retrieval in production)"""
    chunk_path = os.path.join(CHUNKS_DIR, f"{chunk_id}.json")
    if not os.path.exists(chunk_path):
        raise FileNotFoundError(f"Chunk {chunk_id} not found")
    with open(chunk_path) as f:
        payload = json.load(f)
    data = decode_from_chain(payload)
    return data.decode('utf-8')


# ── SESSION STAMPER ────────────────────────────────────────────

def stamp_session(session_content: str, session_summary: str, tags: list = None) -> dict:
    """
    Called at session end. Compresses and stores the session.
    In production: writes encoded payload to X1 on-chain account.
    In V1: stores locally + prepares on-chain payload.
    """
    print(f"\n[AGENT001] Stamping session to memory...")
    
    if tags is None:
        tags = []
    
    index = load_index()
    
    # Create chunk
    chunk, content = create_chunk(session_content, "session", tags)
    
    # Encode for chain
    print(f"[AGENT001] Encoding {len(content)} bytes...")
    payload = encode_chunk(content, num_segments=64)
    chunk["payload"] = payload
    chunk["on_chain"] = False  # True after actual chain write
    chunk["size_bytes"] = len(content.encode())
    
    # Save chunk locally
    chunk_path = os.path.join(CHUNKS_DIR, f"{chunk['id']}.json")
    with open(chunk_path, "w") as f:
        json.dump(payload, f)
    
    # Update index
    index["chunks"].append({
        "id": chunk["id"],
        "type": chunk["type"],
        "tags": chunk["tags"],
        "timestamp": chunk["timestamp"],
        "size_bytes": chunk["size_bytes"],
        "preview": chunk["content_preview"],
        "summary": session_summary,
        "on_chain": False,
    })
    index["total_sessions"] += 1
    index["last_session"] = chunk["timestamp"]
    
    save_index(index)
    
    print(f"[AGENT001] ✅ Session stamped | chunk_id: {chunk['id']}")
    print(f"[AGENT001] Total sessions in memory: {index['total_sessions']}")
    
    return chunk


# ── MEMORY RETRIEVAL ───────────────────────────────────────────

def search_memory(query: str, max_chunks: int = 3) -> list:
    """
    Semantic search over memory index.
    Returns relevant chunk summaries without blowing context window.
    In V1: keyword matching. V2: vector search.
    """
    index = load_index()
    query_lower = query.lower()
    
    results = []
    for chunk in index["chunks"]:
        score = 0
        # Score by tag match
        for tag in chunk.get("tags", []):
            if query_lower in tag.lower():
                score += 3
        # Score by preview match
        if query_lower in chunk.get("preview", "").lower():
            score += 2
        # Score by summary match
        if query_lower in chunk.get("summary", "").lower():
            score += 2
        # Score by type match
        if query_lower in chunk.get("type", "").lower():
            score += 1
            
        if score > 0:
            results.append((score, chunk))
    
    results.sort(key=lambda x: -x[0])
    return [chunk for _, chunk in results[:max_chunks]]


def load_chunk_content(chunk_id: str) -> str:
    """Load and decode a specific chunk's full content"""
    return decode_chunk(chunk_id)


def get_session_context(query: str = None) -> str:
    """
    Called at session start. Returns lightweight context string.
    Total size: ~5-20KB regardless of total memory size.
    """
    index = load_index()
    
    context_parts = [
        f"AGENT001 Memory Index | Agent: {index['agent_id']}",
        f"Total sessions: {index['total_sessions']}",
        f"Last session: {index.get('last_session', 'none')}",
        f"Memory chunks: {len(index['chunks'])}",
        "",
    ]
    
    if query:
        relevant = search_memory(query)
        if relevant:
            context_parts.append(f"Relevant memory for '{query}':")
            for chunk in relevant:
                context_parts.append(f"  [{chunk['type']}] {chunk['timestamp'][:10]}: {chunk['summary']}")
                context_parts.append(f"    Tags: {', '.join(chunk['tags'])}")
        else:
            context_parts.append(f"No memory found matching '{query}'")
    else:
        # Recent sessions
        recent = index["chunks"][-5:] if index["chunks"] else []
        if recent:
            context_parts.append("Recent memory:")
            for chunk in reversed(recent):
                context_parts.append(f"  [{chunk['type']}] {chunk['timestamp'][:10]}: {chunk['summary']}")
    
    return "\n".join(context_parts)


# ── STATS ──────────────────────────────────────────────────────

def memory_stats() -> dict:
    index = load_index()
    total_bytes = sum(c.get("size_bytes", 0) for c in index["chunks"])
    
    return {
        "agent_id": index["agent_id"],
        "total_sessions": index["total_sessions"],
        "total_chunks": len(index["chunks"]),
        "total_bytes_raw": total_bytes,
        "total_bytes_compressed": total_bytes // 4,  # estimate
        "on_chain_count": sum(1 for c in index["chunks"] if c.get("on_chain")),
        "local_count": sum(1 for c in index["chunks"] if not c.get("on_chain")),
    }


# ── CLI / DEMO ─────────────────────────────────────────────────

if __name__ == "__main__":
    print("=" * 60)
    print("  AGENT 001 Protocol — Memory SDK Demo")
    print("  x1scroll.io | Frankie Five")
    print("=" * 60)

    # Simulate a session being stamped
    demo_session = """
    Session: 2026-04-26 Detroit
    
    Built and shipped:
    - X1 token scanner (x1_token_scan.py) — scans mint authority, bot wallets, social presence
    - TaskKash X1 — micro-task platform Anchor program (JC5VurMZeoGro1akuHgguJg5PyQwjwm7XNiLoK9RxWz1)  
    - Validator self-stake analysis — 2,035 validators, 99.85% foundation delegation, bracket report
    - Onchain Arithmetic Codec — arithmetic coding for pure on-chain data storage
    - DataVault X1 + AGENT 001 protocol design
    
    Key decisions:
    - No token at launch — pure XNT
    - Dev fee = 10x base gas, 5% of dev fee burned
    - Two products: DataVault X1 (general storage) + AGENT 001 (agent memory)
    - V1 ships with basic arithmetic coding, V2 adds adaptive modeling
    
    Mr. Esters preferences:
    - Always Detroit time, never UTC
    - Voice + text always
    - No sycophancy, no filler
    """

    chunk = stamp_session(
        session_content=demo_session,
        session_summary="Built token scanner, TaskKash X1, validator analysis, onchain codec, DataVault/AGENT001 protocol design",
        tags=["build", "datavault", "agent001", "codec", "validator", "taskkash", "xip001"]
    )

    print(f"\n--- Memory Stats ---")
    stats = memory_stats()
    for k, v in stats.items():
        print(f"  {k}: {v}")

    print(f"\n--- Session Context (startup) ---")
    ctx = get_session_context()
    print(ctx)

    print(f"\n--- Semantic Search: 'codec' ---")
    results = search_memory("codec")
    for r in results:
        print(f"  [{r['type']}] {r['summary']}")

    print(f"\n--- Full chunk decode ---")
    content = load_chunk_content(chunk["id"])
    print(f"  Decoded {len(content)} chars ✅")
    print(f"  First 100: {content[:100].strip()}...")
