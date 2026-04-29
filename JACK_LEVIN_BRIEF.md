# DataVault X1 — Technical Brief
### x1scroll.io | April 27, 2026

---

## What Just Happened

At 6:04 AM Detroit time today, Webster's Unabridged Dictionary — **28.9 megabytes of raw text** — was compressed to **8,192 bytes** and written permanently to X1 mainnet. Cost: **0.029 XNT (~$0.000058 USD)**. No IPFS. No Arweave. The actual data, on-chain, forever.

This is the first live proof-of-concept of **pure on-chain data storage using arithmetic coding** on any SVM-compatible chain.

---

## The Protocol

**Core insight:** Any data can be encoded as a single rational number between 0 and 1. That number, represented as a series of u128 integer segments, lives directly in an on-chain account. Decoding requires only the segments + codec parameters — no external dependencies.

**Three codec tiers, one program:**

| Codec | Algorithm | Compression | Best For |
|-------|-----------|-------------|----------|
| V1 | Static arithmetic coding | ~2x | Small files, max compatibility |
| V2 | BWT + MTF + adaptive order-2 context model | ~3-5x | General purpose |
| V3 | BWT + MTF + integer-weight neural prediction | ~5-8x | Large structured data (>9KB) |

**V3 detail:** 3-layer feedforward network with int16 weights (no floating point — deterministic on every platform). Two-pass: train on data, encode with fixed weights, store weights on-chain with compressed payload. 8,864 bytes of neural weights per store. Any client can decode identically.

---

## On-Chain Program

**Program ID:** `8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt`
**Network:** X1 Mainnet
**Architecture:** Anchor (Rust), codec-agnostic

The program is deliberately dumb — it enforces fees, validates accounts, stores an opaque blob. All codec logic lives client-side. V4, V5, V6 can change the compression format without a program redeploy.

**Account blob format:**
```
[0]       codec_version (u8)
[1:3]     weights_len (u16 LE) — 0 for V1/V2, 8864 for V3
[3:3+N]   neural weights (if V3)
[3+N:]    compressed payload segments
```

**Instructions:**
- `initialize_store(store_id, label, codec_version, context_order)`
- `write_segments(offset, segments, original_length, checksum)` — enforces dev fee on-chain
- `finalize_store()` — marks immutable
- `verify_store()` — emits checksum for client verification
- `close_store()` — reclaims rent to owner

**PDA seeds:** `[b"store", owner_pubkey, store_id_u64_le]`

---

## Webster's Dictionary — Live on X1

**Store PDA:** `HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS`

**Finalize transaction:** `4r4g29aSox2dPpWfUFBZGzGEL6Q4vGmZm9KeVsdzAFJysSc7Wjage2BvP9mhQQrTzAmxVKsZcLm47E6B1RM6cz8b`

**Write batch signatures (18 txs):**
```
3oEAjhN35DrWj9CJ6rZ5...  (batch 1)
4KzLZargNKKjZrt2kzVP...  (batch 2)
4oshLJnTvYFTR7ruUzh7...  (batch 3)
Sf7USdp9qfgaqetHZNwt...  (batch 4)
378MtQkAgdyK5yHnTU3u...  (batch 5)
5av7ybjwoWFkMhwzAiSd...  (batch 6)
2aAcwwGfHSaRj4xZAhBC...  (batch 7)
3C71c2FMEXgkc6dfeDPZ...  (batch 8)
XUHRnRfMjbhypGARPZRX...  (batch 9)
5wSB7DARcgUbRJpC59G9...  (batch 10)
56kzggaq8GUB6CZ8k5Hf...  (batch 11)
2oAZ9fWby8KtEfwEbgQj...  (batch 12)
mfZT8znsyBQgeUnHtu2r...  (batch 13)
44zMApXwjofGUbEWHsab...  (batch 14)
EQUudbtFKJh1DyYTucPQ...  (batch 15)
2T2oxoXKvwXshfkfUirS...  (batch 16)
aC7QkV7WwrxEWbCCT1on...  (batch 17)
Dz5v2M99e4mFCtdxuNFp...  (batch 18)
```

**To decode the dictionary yourself:**
```bash
# 1. Fetch the account data
solana account HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS --url https://rpc.mainnet.x1.xyz --output json

# 2. Clone the repo
git clone https://github.com/x1scroll-io/onchain-compress

# 3. Run the decoder
python3 client/codec_v2.py  # decode_from_chain(payload)
```

---

## Economics

**Per write transaction:**
- Dev fee: 100,000 lamports → protocol treasury
- Burn: 20,000 lamports → incinerator (permanent deflation)
- Both enforced on-chain. No bypass possible.

**Cost comparison:**

| Storage | Webster's (28.9MB) | Ownership | Permanent? |
|---------|-------------------|-----------|-----------|
| AWS S3 | ~$8,000 over 10 years | No (rented) | No |
| Google Drive | ~$285 over 10 years | No (rented) | No |
| Arweave | ~$29 one-time | Yes | Probabilistic |
| **DataVault X1** | **$0.000058 one-time** | **Yes** | **Guaranteed** |

---

## GitHub

- **Protocol (Anchor + codecs):** https://github.com/x1scroll-io/onchain-compress
  - `programs/` — Anchor program (Rust)
  - `client/codec.py` — V1 static codec
  - `client/codec_v2.py` — V2 adaptive (BWT + MTF + order-2)
  - `client/codec_v3.py` — V3 neural (int16 weights, deterministic)
  - `encoder-rs/` — Rust encoder (27.6MB in 5.94s)

- **Products (SDK + frontend):** https://github.com/x1scroll-io/datavault-x1
  - `client/codec.ts` — TypeScript SDK
  - `agent001/agent_memory.py` — AGENT 001 persistent memory SDK
  - `whitepaper/` — full technical whitepaper
  - `scripts/write_websters.ts` — the script that just wrote history

---

## What's Next

- **V4:** 8-bit quantized weights (breaks even vs V2 at ~4.5KB, half the overhead)
- **Solana deploy:** Same program, same compression, different rent economics
- **DataVault X1 frontend:** Drag, drop, store. Anyone. No technical knowledge required.
- **AGENT 001:** Persistent on-chain memory for AI agents. First implementation: live on this chain.
- **True on-chain NFTs:** NFT mints pointing to DataVault accounts — actual image data on-chain, not a URL

---

*Built on X1 Network | x1scroll.io*
*"Storage as a one-time purchase that outlives the company that stored it."*
