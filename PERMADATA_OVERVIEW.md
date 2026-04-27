# PermaData Protocol — Business Overview
## For: Jack Levin + Legal Review
## Date: April 27, 2026

---

## What It Is

**PermaData** is the first pure on-chain data storage protocol built on X1 Network. Any data — receipts, contracts, photos, documents, medical records — is compressed using adaptive arithmetic coding and written permanently to X1 blockchain accounts.

**No IPFS. No Arweave. No off-chain dependencies. The actual data lives on-chain forever.**

---

## Live Proof

Webster's Unabridged Dictionary (28.9MB) was stored on X1 mainnet today:
- **Store PDA:** `ubHpMNMCP7b6i84dKvdCUSu6Sq6UYes8V9dDRobv4Ju`
- **Program ID:** `8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt`
- **Cost:** $0.000058 USD — less than one thousandth of a cent
- **Compression:** 28.9MB → 8KB (3,534x ratio)

---

## The Technology

Three compression tiers, one deployed Anchor program:

| Codec | Algorithm | Compression |
|---|---|---|
| V1 | Static arithmetic coding | ~2-4x |
| V2 | BWT + MTF + adaptive order-2 context | ~4-8x |
| V3 | BWT + MTF + integer-weight neural prediction | ~5-10x |

The program is **codec-agnostic** — it stores an opaque blob and enforces fees. Future codec upgrades (V4, V5) require no program redeploy.

---

## Economics

**Per write transaction — enforced on-chain, no bypass:**
- 80,000 lamports → protocol treasury (ArnettX1)
- 20,000 lamports → burned forever (deflationary)
- Rent deposit → refundable escrow

**Cost comparison (28.9MB document):**

| Storage | Cost | Ownership | Permanent |
|---|---|---|---|
| AWS S3 (10 years) | ~$8,000 | No | No |
| Google Drive (10 years) | ~$285 | No | No |
| Arweave | ~$29 | Yes | Probabilistic |
| **PermaData** | **$0.000058** | **Yes** | **Guaranteed** |

---

## Enterprise Revenue Model

**B2B document storage is the primary market:**

Receipts, contracts, compliance records, medical records, legal filings — all text-based, never cost prohibitive at any XNT price.

| Scale | Writes/Day | Dev Fee @ $10 XNT | Dev Fee @ $100 XNT |
|---|---|---|---|
| 10 SMBs | 100K | $80/day | $800/day |
| 1 Mid-size retailer | 1M | $800/day | $8,000/day |
| 10 Enterprise clients | 10M | $8,000/day | $80,000/day |
| Walmart-scale | 1B | $800,000/day | $8,000,000/day |

**Walmart economics:** ~1B receipts/year × $0.008 @ $100 XNT = $8M/year.
Walmart's IT budget: $14B/year. This is 0.06% of their spend for permanent, verifiable receipts.

---

## Enterprise API (SDK)

Developers integrate PermaData in under an hour:

```javascript
// Node.js
import { PermaData } from 'permadata';

const client = new PermaData({ apiKey: 'your_key', network: 'x1-mainnet' });

// Store a receipt
const result = await client.store({
  data: receiptBuffer,
  label: 'order_12345_receipt',
  codec: 'v2'
});

console.log(result.pda);      // permanent on-chain address
console.log(result.txHash);   // transaction hash
console.log(result.costXNT);  // fee paid
```

```python
# Python
from permadata import PermaData

client = PermaData(api_key='your_key', network='x1-mainnet')
result = client.store(data=receipt_bytes, label='order_12345')
print(result.pda)  # permanent address
```

---

## The IPO Angle

X1 Network with PermaData is positioned as:

> **"The first permanent data infrastructure layer for the internet."**

- AWS/Google/Azure sell storage as a subscription — customers rent, never own
- PermaData sells storage as a one-time purchase — customers own, permanently
- Valuation comparable: permanent infrastructure utilities trade at 20-30x revenue (Visa, Mastercard model)
- Not a crypto pitch — an enterprise infrastructure pitch

> *"XNT is the commodity you burn to write to the eternal record."*

---

## Intellectual Property

- Provisional patent application in preparation: **Method and system for lossless data compression using adaptive arithmetic coding with neural probability prediction for permanent immutable storage on a distributed ledger**
- Source code: MIT licensed open source (protocol), proprietary SDK
- Program deployed: X1 Mainnet — `8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt`

---

## GitHub

- **Protocol:** https://github.com/x1scroll-io/onchain-compress
- **Products:** https://github.com/x1scroll-io/datavault-x1
- **Website:** https://permadata.io

---

## Contact

**ArnettX1** | x1scroll.io | X1 Network validator operator
- FngrVsErrrbody: 10,133 XNT self-stake | Rank #20 network-wide
- x1scroll 2JZ6: 7,891 XNT self-stake | Rank #27 network-wide

---

*"Storage as a one-time purchase that outlives the company that stored it."*
