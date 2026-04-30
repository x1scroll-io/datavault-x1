# Agent 001 Memory Protocol

**Permanent, encrypted, on-chain AI agent memory for X1 chain.**

Your AI agent's knowledge — decisions, context, infrastructure, state — encoded, encrypted with your key, compressed, and stored immutably on X1 chain. Wakes up knowing everything, every session.

---

## One-Line Install

```bash
curl -sSf https://raw.githubusercontent.com/x1scroll-io/datavault-x1/main/agent001-cli/install.sh | bash
```

---

## Quick Start

```bash
# 1. Configure (add to your .bashrc / .zshrc)
export AGENT001_KEYPAIR_PATH=~/.config/solana/id.json
export AGENT001_INDEX_PATH=~/memory/AGENT_001_INDEX.md
export AGENT001_RPC_URL=https://rpc.mainnet.x1.xyz

# 2. Recall memory from chain (run on session start)
agent001 recall

# 3. Commit memory to chain (run on session end)
agent001 commit

# 4. Preview changes + cost before committing
agent001 commit --dry-run

# 5. Check chain state
agent001 status
```

---

## How It Works

### Version Chain Architecture

```
Genesis (v1)     →  Delta (v2)  →  Delta (v3)  →  Delta (v4) ...
156 stores           1-3 stores      1-3 stores      1-3 stores
~$9.38 once          ~$0.06          ~$0.06          ~$0.06
```

1. **Genesis upload** — full brain index encoded, encrypted (AES-256-GCM), compressed (arithmetic V3), stored across 156 on-chain stores. One-time cost.

2. **Delta commits** — each session, only what *changed* is written to chain as a new delta. Section-level diff. Typically 1–3 stores per session.

3. **Recall** — fast path: decrypts local bin in ~3 seconds. Chain path: fetches all PDAs, reassembles, decrypts. Applies deltas in version order.

4. **Staking yield** — stored data accumulates yield against the X1 validator network. Owners can claim 70% of earned yield back.

---

## Cost Model

| Operation | XNT | USD (@ $0.60) |
|---|---|---|
| Initial brain upload (156 stores) | 15.6 XNT | ~$9.38 |
| Session delta commit (avg 2 stores) | 0.0002 XNT | ~$0.00012 |
| Annual cost (1 session/day) | ~0.073 XNT | ~$0.044 |
| No changes | 0 XNT | $0 |

---

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `AGENT001_KEYPAIR_PATH` | Path to Solana keypair JSON | **required** |
| `AGENT001_INDEX_PATH` | Path to memory index file | `./AGENT_001_INDEX.md` |
| `AGENT001_ENCODER_PATH` | Path to PermaData encode binary | auto-detected |
| `AGENT001_DECODER_PATH` | Path to PermaData decode binary | auto-detected |
| `AGENT001_RPC_URL` | X1 RPC endpoint | `https://rpc.mainnet.x1.xyz` |
| `AGENT001_RECALL_MODE` | `local` \| `chain` \| `chain-clean` | `local` |

---

## Recall Modes

| Mode | Description |
|---|---|
| `local` | Fast (~3 sec). Uses local encrypted bin as cache. |
| `chain` | Fetches all chunks from chain. Slower but guaranteed fresh. |
| `chain-clean` | Fetch from chain, then delete local bin to free disk. |

---

## CLI Reference

```
agent001 recall                  Restore memory from chain
agent001 commit                  Commit delta (changed sections only)
agent001 commit --dry-run        Preview changes + cost
agent001 commit --force          Commit even if no changes
agent001 commit --full           Full re-upload (compaction)
agent001 status                  Show chain state + wallet balance
agent001 init                    Setup guide
```

---

## Security

- **Your key never leaves your machine.** The AES-256-GCM encryption key is derived from your Solana private key bytes + a salt — never stored, never transmitted.
- **On-chain data is unreadable without your key.** Anyone can see the encrypted blobs. Nobody can read them.
- **Immutable audit trail.** Every version persists on-chain permanently. Full history traversable via `prev_store_id`.

---

## Built on PermaData

Agent 001 is built on top of the [PermaData Protocol](https://permadata.io) — permanent on-chain storage for X1 chain.

Program ID: `8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt`
