import { Keypair, PublicKey } from '@solana/web3.js';

export interface PermaDataOptions {
  /** X1 wallet keypair */
  wallet: Keypair;
  /** Network: 'x1-mainnet' | 'x1-devnet' | custom RPC URL */
  network?: string;
  /** API key for managed service (optional — direct on-chain works without) */
  apiKey?: string;
}

export interface StoreOptions {
  /** Human-readable label for this store (max 64 chars) */
  label?: string;
  /** Codec version: 'v1' | 'v2' | 'v3' — default 'v2' */
  codec?: 'v1' | 'v2' | 'v3';
  /** Store ID (auto-generated if not provided) */
  storeId?: bigint;
}

export interface StoreResult {
  /** Permanent on-chain address — use this to retrieve the data forever */
  pda: string;
  /** Initialize transaction signature */
  initTx: string;
  /** Write transaction signatures (one per batch) */
  writeTxs: string[];
  /** Finalize transaction signature */
  finalizeTx: string;
  /** Original data size in bytes */
  originalBytes: number;
  /** Compressed size stored on-chain */
  compressedBytes: number;
  /** Compression ratio achieved */
  compressionRatio: number;
  /** Fees paid */
  cost: {
    xnt: number;
    lamports: number;
    usdEstimate: number;
  };
  /** SHA256 checksum of original data */
  checksum: bigint;
  /** Codec used */
  codec: string;
  /** Store ID */
  storeId: bigint;
}

export interface RetrieveResult {
  /** Original data as Buffer */
  data: Buffer;
  /** Metadata from on-chain account */
  metadata: {
    label: string;
    owner: string;
    originalBytes: number;
    compressedBytes: number;
    codec: string;
    checksum: bigint;
    isFinalized: boolean;
  };
  /** Checksum verified */
  verified: boolean;
}

export interface CostEstimate {
  originalBytes: number;
  compressedBytes: number;
  compressionRatio: number;
  rentXNT: number;
  devFeeXNT: number;
  burnXNT: number;
  totalXNT: number;
  usdAt040: number;
  usdAt1: number;
  usdAt10: number;
}
