# Decoding Webster's Dictionary from X1 Blockchain

Webster's Unabridged Dictionary (28.9MB) is permanently stored on X1 mainnet.
No IPFS. No Arweave. The actual data, on-chain, forever.

---

## ✅ Webster's v2 — CURRENT (Fast Decode)

**Store PDA:** `HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS`
**Encoder:** Rust BigUint (correct, 6.75 seconds to encode)
**Decode time:** ~5-10 minutes (Python decoder, large file)

**One-liner (Rust decoder — fast verification):**
```bash
# Clone and build the Rust decoder
git clone https://github.com/x1scroll-io/onchain-compress
cd onchain-compress/encoder-rs
cargo build --release
./target/release/decode HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS --output websters.txt
```

**Alternative (Python decoder — full file output):**
```bash
git clone https://github.com/x1scroll-io/datavault-x1
cd datavault-x1
python3 scripts/decode_websters.py websters_output.txt
```

---

## ⚠️ Webster's v1 — HISTORICAL RECORD (Corrupted, Slow)

**Store PDA:** `ubHpMNMCP7b6i84dKvdCUSu6Sq6UYes8V9dDRobv4Ju`
**Encoder:** Rust (original, had overflow bug)
**Status:** Corrupted segments — decode will produce garbage output

> ⚠️ **Note:** v1 was the first ever store on the PermaData protocol.
> It was encoded with an early Rust encoder that had a `saturating_mul` overflow bug —
> the encoded fraction overflowed to ~1.0, producing all 0xFF segments.
> This is why we built the versioned storage (`update_store`) feature —
> so data can be corrected without erasing history.
>
> If you try to decode v1, the Python decoder will run for **approximately 1 hour**
> and produce corrupted output. This is expected behavior — the segments are invalid.
> This is preserved as proof of the immutability and versioning system working correctly.

To decode v1 (for research purposes only — output will be wrong):
```bash
# WARNING: ~1 hour runtime, corrupted output
git clone https://github.com/x1scroll-io/onchain-compress
cd onchain-compress
solana account ubHpMNMCP7b6i84dKvdCUSu6Sq6UYes8V9dDRobv4Ju \
  --url https://rpc.mainnet.x1.xyz --output json > v1_corrupted.json
python3 client/codec_v2.py  # ~1 hour, will produce garbage
```

---

## Version Chain

```
Webster's v1 (April 27, 2026)
  PDA: ubHpMNMCP7b6i84dKvdCUSu6Sq6UYes8V9dDRobv4Ju
  Status: Corrupted — Rust encoder overflow bug
  Lives on-chain forever (immutable)
    ↓
Webster's v2 (April 29, 2026)
  PDA: HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS
  Status: ✅ Correct — Rust BigUint encoder
  Decode: python3 scripts/decode_websters.py
```

This is the versioned storage system in action.
Old data is never deleted. History is permanent.
Updates cost a premium fee (1,000,000 lamports).

---

**Program:** `8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt`
**Network:** X1 Mainnet
**Docs:** https://permadata.io
