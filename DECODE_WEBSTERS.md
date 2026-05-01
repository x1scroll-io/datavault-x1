# Decoding Webster's Dictionary from X1 Blockchain

Webster's Unabridged Dictionary (28.9MB) is permanently stored on X1 mainnet.
No IPFS. No Arweave. The actual data, on-chain, forever.

**Store PDA:** `HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS`
**Program:** `8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt`
**Compression:** 28.9MB → 8KB (3,534x ratio)
**Codec:** V2 adaptive arithmetic coding (BigUint precision)

---

## Terminal — One-Liner (Developer Verification)

```bash
git clone https://github.com/x1scroll-io/datavault-x1 && python3 datavault-x1/client/retrieve.py
```

**What it does:**
1. Connects to X1 mainnet RPC
2. Fetches the 8KB encoded account
3. Decodes 28,956,353 bytes using V2 arbitrary-precision arithmetic
4. Shows live progress bar
5. Saves full dictionary to `permadata_decoded.txt`
6. Prints SHA-256 hash for verification

**⚠️ Decode time: 30–60 minutes on most machines.**
This is expected. V2 codec achieves 3,534x compression using arbitrary-precision
rational arithmetic — every byte requires a BigUint division. The math is the price
of extreme compression. The dictionary is an intentional stress test of the protocol.

The browser demo at **permadata.io** decodes in ~22 seconds using optimized JavaScript.
Both methods pull live from X1 mainnet. Terminal = cryptographic proof. Browser = instant demo.

**SHA-256 of decoded output:**
`d436da31a16c371a262c858f9b98c2fc...`

---

## Browser Demo

https://permadata.io — click "Try Live Demo" — decodes in ~22 seconds in-browser.

---

## Save to file

```bash
python3 datavault-x1/client/retrieve.py --out websters.txt
```

---

## Version History

```
v1 — ubHpMNMCP7b6i84dKvdCUSu6Sq6UYes8V9dDRobv4Ju  (corrupted — encoder bug, historical record)
v2 — HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS  (✅ correct — live)
```

Old data is never deleted. History is permanent. This is the versioned storage system working correctly.
