#!/usr/bin/env python3
"""
AGENT 001 Protocol — Persistent Agent Memory via PermaData
==========================================================
Gives any AI agent persistent, on-chain memory. No Alzheimer's.
No IPFS. No external dependencies. Pure X1 on-chain storage.

Architecture:
  Session End  → build context → V3 encode → write to X1 via PermaData
  Session Start → fetch from chain → V3 decode → full continuity

Codec: V3 (standard arithmetic coding, bit-emit renormalization)
Chain: X1 Mainnet | Program: 8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt

Author: x1scroll.io | Frankie Five
"""

import json
import os
import sys
import struct
import hashlib
import subprocess
import tempfile
import base64
import urllib.request
from datetime import datetime

# ── CONFIG ───────────────────────────────────────────────────
ENCODER_BIN   = "/root/.openclaw/workspace/projects/onchain-compress/onchain-compress/encoder-rs/target/release/encode"
DECODER_BIN   = "/root/.openclaw/workspace/projects/onchain-compress/onchain-compress/encoder-rs/target/release/decode"
RPC           = "https://rpc.mainnet.x1.xyz"
PROGRAM_ID    = "8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt"
TREASURY      = "A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK"
WALLET_KEY    = "/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json"
AGENT001_DIR  = os.path.expanduser("~/.agent001")
INDEX_FILE    = os.path.join(AGENT001_DIR, "index.json")
CHUNKS_DIR    = os.path.join(AGENT001_DIR, "chunks")
CODEC_V3      = 3

# Memory encryption key — derived from treasury PRIVATE key bytes + salt
# Never derivable from public information. Requires the actual key file.
# To decrypt: must have /root/.openclaw/workspace/memory/A1TRS3i2...json
def _derive_memory_key() -> str:
    import hashlib as _h, json as _j
    _kp = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json'
    try:
        _kb = bytes(_j.load(open(_kp)))
        return _h.sha256(_kb + b'agent001-memory-v3').hexdigest()
    except Exception as e:
        raise RuntimeError(f'Cannot derive memory key: {e}. Key file required.')

MEMORY_ENCRYPT_KEY = _derive_memory_key()

os.makedirs(AGENT001_DIR, exist_ok=True)
os.makedirs(CHUNKS_DIR, exist_ok=True)


# ── V3 ENCODE / DECODE ────────────────────────────────────────

def v3_encode(content: str, encrypt: bool = True) -> bytes:
    """Encode string content using V3 Rust codec. Encrypted by default."""
    with tempfile.NamedTemporaryFile(suffix='.txt', delete=False) as f:
        f.write(content.encode('utf-8'))
        input_path = f.name
    output_path = input_path + '.bin'
    try:
        cmd = [ENCODER_BIN, input_path, '--output', output_path]
        if encrypt:
            cmd += ['--encrypt', MEMORY_ENCRYPT_KEY]
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode != 0:
            raise RuntimeError(f"V3 encoder failed: {result.stderr}")
        with open(output_path, 'rb') as f:
            return f.read()
    finally:
        os.unlink(input_path)
        if os.path.exists(output_path):
            os.unlink(output_path)


def v3_decode(bin_data: bytes) -> str:
    """Decode V3 binary data. Auto-decrypts if encrypted flag is set."""
    with tempfile.NamedTemporaryFile(suffix='.bin', delete=False) as f:
        f.write(bin_data)
        input_path = f.name
    output_path = input_path + '.out'
    try:
        cmd = [DECODER_BIN, input_path, '--output', output_path]
        # Auto-decrypt if encrypted flag set in header
        if len(bin_data) > 0 and (bin_data[0] & 1):
            cmd += ['--decrypt', MEMORY_ENCRYPT_KEY]
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode != 0:
            raise RuntimeError(f"V3 decoder failed: {result.stderr}")
        with open(output_path, 'r') as f:
            return f.read()
    finally:
        os.unlink(input_path)
        if os.path.exists(output_path):
            os.unlink(output_path)


def v3_sha256(bin_data: bytes) -> str:
    """Extract SHA256 from V3 binary header (bytes 9-41)."""
    return bin_data[9:41].hex()


# ── INDEX ──────────────────────────────────────────────────────

def load_index() -> dict:
    if os.path.exists(INDEX_FILE):
        with open(INDEX_FILE) as f:
            return json.load(f)
    return {
        "agent_id": "frankie-five",
        "protocol": "agent001-v2",
        "codec": "v3-permadata",
        "created": datetime.utcnow().isoformat(),
        "chunks": [],
        "total_sessions": 0,
        "last_session": None,
    }


def save_index(index: dict):
    with open(INDEX_FILE, "w") as f:
        json.dump(index, f, indent=2)


# ── STAMP SESSION (Phase 2 + 3) ────────────────────────────────

def stamp_session(
    session_content: str,
    session_summary: str,
    tags: list = None,
    write_to_chain: bool = False,
    store_id: int = None,
) -> dict:
    """
    Called at session end.
    Phase 2: encode + save locally.
    Phase 3: encode + write to X1 via PermaData (write_to_chain=True).

    Returns chunk metadata dict.
    """
    print(f"\n[AGENT001] Stamping session...")
    if tags is None:
        tags = []

    index = load_index()

    # Build chunk ID from content hash
    chunk_id = hashlib.sha256(
        f"{datetime.utcnow().isoformat()}{session_content[:50]}".encode()
    ).hexdigest()[:16]

    print(f"[AGENT001] Encoding {len(session_content)} bytes with V3 codec...")
    bin_data = v3_encode(session_content)
    sha256   = v3_sha256(bin_data)

    # Parse header for stats
    flags           = bin_data[0]
    original_length = struct.unpack_from('<Q', bin_data, 1)[0]
    compressed_len  = len(bin_data) - 41
    ratio           = round(original_length / compressed_len, 2) if compressed_len > 0 else 0

    print(f"[AGENT001] Encoded: {original_length} → {compressed_len} bytes ({ratio}x) | SHA256: {sha256[:16]}...")

    # Save bin locally
    bin_path = os.path.join(CHUNKS_DIR, f"{chunk_id}.bin")
    with open(bin_path, 'wb') as f:
        f.write(bin_data)

    on_chain   = False
    store_pda  = None

    if write_to_chain:
        if store_id is None:
            import time
            store_id = int(time.time())
        print(f"[AGENT001] Writing to X1 chain (store_id={store_id})...")
        store_pda = _write_to_chain(bin_data, chunk_id, session_summary, store_id)
        if store_pda:
            on_chain = True
            print(f"[AGENT001] ✅ On-chain: {store_pda}")
        else:
            print(f"[AGENT001] ⚠️  Chain write failed — saved locally only")

    # Update index
    chunk_meta = {
        "id":         chunk_id,
        "type":       "session",
        "tags":       tags,
        "timestamp":  datetime.utcnow().isoformat(),
        "size_bytes": original_length,
        "compressed": compressed_len,
        "sha256":     sha256,
        "ratio":      ratio,
        "preview":    session_content[:120] + "..." if len(session_content) > 120 else session_content,
        "summary":    session_summary,
        "on_chain":   on_chain,
        "store_pda":  store_pda,
        "bin_path":   bin_path,
    }
    index["chunks"].append(chunk_meta)
    index["total_sessions"] += 1
    index["last_session"] = chunk_meta["timestamp"]
    save_index(index)

    print(f"[AGENT001] ✅ Stamped | id: {chunk_id} | on_chain: {on_chain}")
    print(f"[AGENT001] Total sessions: {index['total_sessions']}")
    return chunk_meta


def _write_to_chain(bin_data: bytes, chunk_id: str, label: str, store_id: int) -> str | None:
    """
    Write V3 encoded binary to X1 via PermaData write_store.
    Returns store PDA string if successful, None on failure.
    Phase 3 — requires funded wallet + Solana CLI.
    """
    try:
        # Save manifest for SDK transaction
        manifest = {
            "version":         "v3",
            "codec_version":   CODEC_V3,
            "label":           label[:64],
            "store_id":        store_id,
            "chunk_id":        chunk_id,
            "original_length": struct.unpack_from('<Q', bin_data, 1)[0],
            "sha256":          bin_data[9:41].hex(),
            "is_encrypted":    bool(bin_data[0] & 1),
            "compressed_bytes": len(bin_data) - 41,
            "rpc":             RPC,
            "program_id":      PROGRAM_ID,
            "treasury":        TREASURY,
            "timestamp":       int(__import__('time').time()),
        }
        manifest_path = os.path.join(CHUNKS_DIR, f"{chunk_id}_manifest.json")
        with open(manifest_path, 'w') as f:
            json.dump(manifest, f, indent=2)

        # TODO Phase 3: invoke write_store instruction via Anchor client
        # Placeholder — manifest is ready, transaction wiring next
        print(f"[AGENT001] Manifest saved: {manifest_path}")
        print(f"[AGENT001] Phase 3 chain write: TODO — manifest ready for SDK tx")
        return None  # Will return store PDA once Phase 3 tx is wired

    except Exception as e:
        print(f"[AGENT001] Chain write error: {e}")
        return None


# ── MEMORY RETRIEVAL ───────────────────────────────────────────

def search_memory(query: str, max_chunks: int = 3) -> list:
    index = load_index()
    query_lower = query.lower()
    results = []
    for chunk in index["chunks"]:
        score = 0
        for tag in chunk.get("tags", []):
            if query_lower in tag.lower(): score += 3
        if query_lower in chunk.get("preview", "").lower(): score += 2
        if query_lower in chunk.get("summary", "").lower(): score += 2
        if query_lower in chunk.get("type", "").lower(): score += 1
        if score > 0:
            results.append((score, chunk))
    results.sort(key=lambda x: -x[0])
    return [c for _, c in results[:max_chunks]]


def load_chunk_content(chunk_id: str) -> str:
    bin_path = os.path.join(CHUNKS_DIR, f"{chunk_id}.bin")
    if not os.path.exists(bin_path):
        raise FileNotFoundError(f"Chunk {chunk_id} not found at {bin_path}")
    with open(bin_path, 'rb') as f:
        return v3_decode(f.read())


def get_session_context(query: str = None) -> str:
    index = load_index()
    parts = [
        f"AGENT001 Memory | Agent: {index['agent_id']} | Protocol: {index.get('protocol','v2')}",
        f"Sessions: {index['total_sessions']} | Last: {index.get('last_session','none')[:10] if index.get('last_session') else 'none'}",
        f"Chunks: {len(index['chunks'])} | On-chain: {sum(1 for c in index['chunks'] if c.get('on_chain'))}",
        "",
    ]
    if query:
        relevant = search_memory(query)
        if relevant:
            parts.append(f"Relevant memory for '{query}':")
            for c in relevant:
                parts.append(f"  [{c['type']}] {c['timestamp'][:10]}: {c['summary']}")
                parts.append(f"    Tags: {', '.join(c['tags'])}")
    else:
        recent = index["chunks"][-5:] if index["chunks"] else []
        if recent:
            parts.append("Recent sessions:")
            for c in reversed(recent):
                chain_flag = "⛓️" if c.get("on_chain") else "💾"
                parts.append(f"  {chain_flag} [{c['timestamp'][:10]}]: {c['summary']}")
    return "\n".join(parts)


def memory_stats() -> dict:
    index = load_index()
    total_raw = sum(c.get("size_bytes", 0) for c in index["chunks"])
    total_comp = sum(c.get("compressed", 0) for c in index["chunks"])
    return {
        "agent_id":       index["agent_id"],
        "protocol":       index.get("protocol", "v2"),
        "codec":          index.get("codec", "v3-permadata"),
        "total_sessions": index["total_sessions"],
        "total_chunks":   len(index["chunks"]),
        "total_bytes_raw": total_raw,
        "total_bytes_compressed": total_comp,
        "compression_ratio": round(total_raw / total_comp, 2) if total_comp > 0 else 0,
        "on_chain_count": sum(1 for c in index["chunks"] if c.get("on_chain")),
        "local_count":    sum(1 for c in index["chunks"] if not c.get("on_chain")),
    }


# ── CLI ────────────────────────────────────────────────────────

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="AGENT 001 Memory SDK")
    parser.add_argument("command", choices=["stamp", "stats", "context", "search", "decode"], nargs="?", default="stats")
    parser.add_argument("--content", help="Session content to stamp")
    parser.add_argument("--summary", help="Session summary")
    parser.add_argument("--tags", help="Comma-separated tags")
    parser.add_argument("--query", help="Search query")
    parser.add_argument("--chunk-id", help="Chunk ID to decode")
    parser.add_argument("--chain", action="store_true", help="Write to chain (Phase 3)")
    args = parser.parse_args()

    if args.command == "stats":
        stats = memory_stats()
        print(json.dumps(stats, indent=2))

    elif args.command == "context":
        print(get_session_context(args.query))

    elif args.command == "search":
        results = search_memory(args.query or "")
        for r in results:
            print(f"[{r['type']}] {r['timestamp'][:10]}: {r['summary']}")
            print(f"  Tags: {', '.join(r['tags'])}")

    elif args.command == "decode":
        if not args.chunk_id:
            print("--chunk-id required")
            sys.exit(1)
        content = load_chunk_content(args.chunk_id)
        print(content)

    elif args.command == "stamp":
        content = args.content or sys.stdin.read()
        summary = args.summary or content[:80]
        tags    = [t.strip() for t in args.tags.split(",")] if args.tags else []
        chunk   = stamp_session(content, summary, tags, write_to_chain=args.chain)
        print(json.dumps({k: v for k, v in chunk.items() if k != "preview"}, indent=2))
