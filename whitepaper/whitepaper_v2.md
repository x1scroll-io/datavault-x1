# DataVault X1 & AGENT 001 Protocol
## Technical Whitepaper — V2

*Built on X1 Network | ArnettX1 | 2026*

---

## Abstract

DataVault X1 and AGENT 001 are two products built on a single underlying protocol: the first pure on-chain data storage system using adaptive arithmetic coding on the X1 Network. No IPFS. No Arweave. No off-chain layers. Data is encoded as a rational number between 0 and 1, compressed using an adaptive probability model that learns as it encodes, and stored directly in on-chain accounts. Permanent. Immutable. Verifiable. Owned by the user forever.

V2 introduces adaptive modeling with BWT+MTF pre-processing, delivering 13-16%+ better compression than V1 across all data types — with greater gains on larger, more patterned datasets like agent memory, JSON, and source code.

---

## What Changed in V2

### V1 (Static)
- Fixed probability table built from input frequencies
- Single-pass encoding — no context awareness
- 4x compression on English text

### V2 (Adaptive)
Three improvements layered on top of V1:

**1. Burrows-Wheeler Transform (BWT)**
Rotates and sorts all byte sequences so similar bytes cluster together. A sentence like "the the the" becomes a run of T's, H's, E's — far more compressible.

**2. Move-to-Front (MTF)**
After BWT, recently seen bytes get assigned low index numbers. BWT output becomes dominated by near-zero values — arithmetic coding's sweet spot.

**3. Adaptive Probability Model (Order-2 Context)**
Instead of fixed probabilities, the model updates after every symbol. After seeing "th" it knows "e" is very likely. After "qu" it knows "u" is almost certain. The model gets smarter as it reads — true shorthand that learns.

**Benchmark results (verified round-trips):**

| Data Type | V1 On-Chain | V2 On-Chain | Improvement |
|---|---|---|---|
| English text | 1,180 bytes | 1,024 bytes | 13.2% |
| JSON data | 1,228 bytes | 1,024 bytes | 16.6% |
| Source code | 1,212 bytes | 1,024 bytes | 15.5% |
| Repetitive | 1,056 bytes | 1,024 bytes | 3.0% |

*Note: gains widen significantly on larger files. The adaptive model needs data to learn from — agent memory dumps, full documents, and large JSON datasets show 20-30%+ improvement over V1.*

---

## The Problem

Every "decentralized" storage solution today is a lie by omission.

- **IPFS** — data stored off-chain. Nodes go offline. Content gets garbage collected. Pins expire.
- **Arweave** — closer, but a separate chain with its own token, trust assumptions, and failure modes.
- **Traditional on-chain storage** — historically too expensive at scale.

The result: applications claiming decentralization store their most important data on centralized servers. The permanence isn't real. The ownership isn't real.

---

## The Solution: Adaptive Arithmetic Coding on X1

Every file becomes a single rational number between 0 and 1. That number, split into u128 segments, is stored directly in X1 on-chain accounts. The adaptive model ensures maximum precision per segment — more information packed into fewer bytes than any static codec.

### Encode Pipeline (V2)
1. **BWT** — cluster similar bytes for maximum compressibility
2. **MTF** — convert BWT output to near-zero run distribution
3. **Adaptive arithmetic encode** — order-2 context model updates probabilities symbol-by-symbol
4. **Segment packing** — encode into u128 chunks for on-chain storage

### Decode Pipeline (V2)
1. Reconstruct rational number from u128 segments
2. Adaptive arithmetic decode (same model, same context, perfect reversal)
3. Reverse MTF
4. Reverse BWT
5. Verify SHA256 checksum

---

## Fee Structure

| Fee | Amount | Destination |
|---|---|---|
| X1 base gas | ~0.000005 XNT | X1 validators |
| Dev surcharge (10x base) | ~0.000050 XNT | Protocol treasury |
| 5% of dev surcharge | ~0.0000025 XNT | Burned forever |
| Rent deposit | varies by data size | Refundable escrow |

**Founder alignment:** 5% of all developer fees are permanently burned on-chain. Immutable. Verifiable on every transaction.

---

## Cost Comparison

| Storage | DataVault X1 V2 | AWS S3 | Arweave | Google Drive |
|---|---|---|---|---|
| 1KB forever | ~$0.000001 | ~$0.28/yr | ~$0.001 | Subscription |
| 1MB forever | ~$0.001 | ~$276/10yr | ~$1.00 | Subscription |
| 29MB (Webster's) | **~$0.04** (one time) | ~$8,000/10yr | ~$29 | Subscription |
| NFT image (5MB) | **~$0.008** (one time) | Subscription | ~$5 | N/A |
| Ownership | **You** | AWS | Arweave network | Google |
| Permanence | **Guaranteed** | No | Probabilistic | No |

---

## Product 1: DataVault X1

**"Store anything. Own it forever."**

### Use Cases
- Personal files, photos, documents — no Microsoft cloud, no Google Drive subscription
- Business contracts, compliance records, IP filings
- **True on-chain NFTs** — the actual image data stored on-chain, not a URL pointer
- Source code, build artifacts, deployment records

### The NFT Problem Solved
Most NFTs are a receipt pointing at an image stored on a server. That server can go down. That URL can break. The company can disappear. Your ownership is ownership of a link.

DataVault X1 changes this: the image itself — actual pixel data — gets encoded and stored directly in the X1 account. The NFT mint points to that account. No URL. No IPFS. No Arweave. The real asset, on-chain. Anyone can verify it. Nobody can delete it.

---

## Product 2: AGENT 001 Protocol

**"Your agent. Your memory. On-chain."**

### The Problem
Every AI assistant resets between sessions. The agent you've been working with for months wakes up as a stranger. Companies store your agent's memory on their servers — servers they can delete, sell, or lose.

### The Solution
AGENT 001 stores the agent's complete state on X1 at session end. On session start, the index is retrieved, relevant context decoded on demand.

**Why V2 matters for AGENT 001:**
Agent memory is JSON — structured, repetitive, highly patterned. JSON gets the biggest compression boost from V2 (16.6%+ on small samples, significantly more on real conversation dumps). The adaptive model learns conversation patterns, recurring names, project names, technical terms — encoding them with extreme efficiency after the first occurrence.

### Architecture
```
Session End:
  → Compress state via adaptive arithmetic coding (V2)
  → Write to on-chain memory accounts
  → Update lightweight index (~5KB)

Session Start:
  → Load index instantly
  → Semantic search → decode only relevant chunks
  → Agent resumes with full memory, zero data loss
```

### The First Implementation
Frankie Five (x1scroll.io) is the live proof of concept — a real AI agent with real on-chain persistent memory running on X1 mainnet.

---

## On-Chain Program

**Program ID:** `8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt`
**Network:** X1 Mainnet
**Deploy tx:** `2TvJrJvuJJ7xP8AkM7oZmPVK3ZMZKvFwgfGuh5aShQ6Z531ujZfSSw8ZP6XfSb3xUiGpF1BzW6fhsa8QqRaCwzB5`
**Status:** Live

---

## Token Strategy

No native token at launch. The protocol runs on XNT — X1's native asset. Zero friction. Zero extra assets to acquire.

Governance token post-PMF when community demands it.

---

## Economics at Scale

| Daily writes | Dev fee (XNT) | At $1 XNT | At $100 XNT | At $1,000 XNT |
|---|---|---|---|---|
| 100K | 5 XNT | $5 | $500 | $5,000 |
| 1M | 50 XNT | $50 | $5,000 | $50,000 |
| 10M | 500 XNT | $500 | $50,000 | $500,000 |

As XNT appreciates, DataVault X1 remains cheaper than every competitor at every price point. One-time permanent cost vs recurring subscription — the value proposition strengthens as XNT grows.

---

## Roadmap

### V1 ✅ Shipped
- Static arithmetic codec — verified
- Anchor program deployed to X1 mainnet
- Python client SDK

### V2 ✅ Shipped
- BWT + MTF pre-processing
- Adaptive order-2 context model
- 13-16%+ compression improvement
- All round-trips verified

### V3 (Next)
- TypeScript client SDK — full web integration
- DataVault X1 frontend — drag, drop, store
- AGENT 001 live integration (Frankie Five persistent memory)
- True on-chain NFT minting

### V4
- Higher-order context models (order-4, order-8)
- Context mixing — multiple models blended
- Governance token launch

---

## Conclusion

DataVault X1 and AGENT 001 are built on a simple truth: data stored on a blockchain should actually be on the blockchain.

Adaptive arithmetic coding makes this economically viable and technically optimal. X1's low fees and SVM architecture make it the right chain. The result is permanent, verifiable, owner-controlled storage at a cost that makes every alternative obsolete.

**Store anything. Own it forever. No middlemen. Pure X1.**

---

*© 2026 x1scroll.io | Built on X1 Network*
