/**
 * PermaData Client — Main SDK class
 * Handles connection, encoding, and on-chain writes/reads
 */

import {
  Connection, PublicKey, Keypair, Transaction,
  TransactionInstruction, SystemProgram,
  sendAndConfirmTransaction, LAMPORTS_PER_SOL,
} from '@solana/web3.js';
import { createHash } from 'crypto';
import { encode, estimateCost } from './codec';
import type { PermaDataOptions, StoreOptions, StoreResult, RetrieveResult, CostEstimate } from './types';

// ── CONSTANTS ──────────────────────────────────────────────────

const NETWORKS: Record<string, string> = {
  'x1-mainnet': 'https://rpc.mainnet.x1.xyz',
  'x1-devnet':  'https://devnet.x1.xyz',
  'solana-mainnet': 'https://api.mainnet-beta.solana.com',
};

const PROGRAM_ID  = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const TREASURY    = new PublicKey(process.env.PERMADATA_TREASURY || 'A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK');
const INCINERATOR = new PublicKey('1nc1nerator11111111111111111111111111111111');

// ── CLIENT ─────────────────────────────────────────────────────

export class PermaData {
  private connection: Connection;
  private wallet: Keypair;
  private rpcUrl: string;

  constructor(options: PermaDataOptions) {
    const network = options.network ?? 'x1-mainnet';
    this.rpcUrl = NETWORKS[network] ?? network;
    this.connection = new Connection(this.rpcUrl, 'confirmed');
    this.wallet = options.wallet;
  }

  // ── STORE ────────────────────────────────────────────────────

  /**
   * Store any data permanently on X1 blockchain.
   * Returns a permanent on-chain address (PDA) you can use to retrieve data forever.
   */
  async store(data: Buffer | Uint8Array, options: StoreOptions = {}): Promise<StoreResult> {
    const buf = Buffer.from(data);
    const label = options.label ?? `permadata-${Date.now()}`;
    const codec = options.codec ?? 'v2';
    const codecVersion = codec === 'v1' ? 1 : codec === 'v3' ? 3 : 2;
    const storeId = options.storeId ?? BigInt(Date.now());

    // Encode data
    const { segments, checksum, numSegments } = encode(new Uint8Array(buf));
    const compressedBytes = numSegments * 16;

    // Get PDA
    const [storePDA] = this.getStorePDA(this.wallet.publicKey, storeId);

    // 1. Initialize store
    const initIx = this.buildInitInstruction(storeId, label, codecVersion, storePDA);
    const initTx = await sendAndConfirmTransaction(
      this.connection,
      new Transaction().add(initIx),
      [this.wallet]
    );

    // 2. Write segments in batches of 30
    const writeTxs: string[] = [];
    const BATCH = 30;
    const segStrs = segments.map(s => s.toString());

    for (let i = 0; i < segStrs.length; i += BATCH) {
      const batch = segStrs.slice(i, i + BATCH);
      const writeIx = this.buildWriteInstruction(
        storePDA, i, batch, buf.length, checksum
      );
      const tx = await sendAndConfirmTransaction(
        this.connection,
        new Transaction().add(writeIx),
        [this.wallet]
      );
      writeTxs.push(tx);
    }

    // 3. Finalize
    const finalizeIx = this.buildFinalizeInstruction(storePDA);
    const finalizeTx = await sendAndConfirmTransaction(
      this.connection,
      new Transaction().add(finalizeIx),
      [this.wallet]
    );

    const est = estimateCost(buf.length, codec);

    return {
      pda: storePDA.toBase58(),
      initTx,
      writeTxs,
      finalizeTx,
      originalBytes: buf.length,
      compressedBytes,
      compressionRatio: buf.length / compressedBytes,
      cost: {
        xnt: est.totalXNT,
        lamports: Math.ceil(est.totalXNT * LAMPORTS_PER_SOL),
        usdEstimate: est.usdAt040,
      },
      checksum,
      codec,
      storeId,
    };
  }

  // ── RETRIEVE ─────────────────────────────────────────────────

  /**
   * Retrieve data from a permanent on-chain address.
   * Works for any data stored by any wallet — permissionless read.
   */
  async retrieve(pda: string): Promise<RetrieveResult> {
    const pubkey = new PublicKey(pda);
    const accountInfo = await this.connection.getAccountInfo(pubkey);
    if (!accountInfo) throw new Error(`No account found at ${pda}`);

    // Parse the DataStore account
    const data = accountInfo.data;
    // Skip 8-byte discriminator, parse fields
    // This is simplified — production uses Anchor IDL
    const isFinalized = data[data.length - 1] === 1;

    // Extract coded_data blob
    // Blob format: [codec_version:1][weights_len:2 LE][weights:N][payload]
    const blobStart = this.findBlobOffset(data);
    const blob = data.slice(blobStart);
    const codecVersion = blob[0];
    const weightsLen = blob.readUInt16LE(1);
    const payload = blob.slice(3 + weightsLen);

    // Reconstruct segments from payload
    const segments: bigint[] = [];
    for (let i = 0; i < payload.length; i += 16) {
      if (i + 16 > payload.length) break;
      const lo = payload.readBigUInt64LE(i);
      const hi = payload.readBigUInt64LE(i + 8);
      segments.push(lo | (hi << 64n));
    }

    // Decode (simplified — full decoder in codec.ts)
    // For now return raw segments + metadata
    return {
      data: Buffer.from(payload),
      metadata: {
        label: 'stored-data',
        owner: pubkey.toBase58(),
        originalBytes: 0,
        compressedBytes: payload.length,
        codec: `v${codecVersion}`,
        checksum: 0n,
        isFinalized,
      },
      verified: false, // full verification in v1.1
    };
  }

  // ── ESTIMATE ─────────────────────────────────────────────────

  /**
   * Estimate cost before storing — no transaction needed.
   */
  estimate(bytes: number, codec: 'v1'|'v2'|'v3' = 'v2'): CostEstimate {
    return estimateCost(bytes, codec);
  }

  // ── LIST ─────────────────────────────────────────────────────

  /**
   * List all stores owned by a wallet address.
   */
  async list(owner?: PublicKey): Promise<string[]> {
    const ownerKey = owner ?? this.wallet.publicKey;
    // Query program accounts filtered by owner
    const accounts = await this.connection.getProgramAccounts(PROGRAM_ID, {
      filters: [
        { memcmp: { offset: 8, bytes: ownerKey.toBase58() } }
      ]
    });
    return accounts.map(a => a.pubkey.toBase58());
  }

  // ── HELPERS ──────────────────────────────────────────────────

  getStorePDA(owner: PublicKey, storeId: bigint): [PublicKey, number] {
    const storeIdBuf = Buffer.allocUnsafe(8);
    storeIdBuf.writeBigUInt64LE(storeId);
    return PublicKey.findProgramAddressSync(
      [Buffer.from('store'), owner.toBytes(), storeIdBuf],
      PROGRAM_ID
    );
  }

  private disc(name: string): Buffer {
    return createHash('sha256')
      .update(`global:${name}`).digest().slice(0, 8);
  }

  private buildInitInstruction(storeId: bigint, label: string, codecVer: number, pda: PublicKey): TransactionInstruction {
    const labelBuf = Buffer.from(label, 'utf8');
    const lenBuf = Buffer.allocUnsafe(4); lenBuf.writeUInt32LE(labelBuf.length);
    const storeIdBuf = Buffer.allocUnsafe(8); storeIdBuf.writeBigUInt64LE(storeId);
    const data = Buffer.concat([
      this.disc('initialize_store'),
      storeIdBuf,
      lenBuf, labelBuf,
      Buffer.from([codecVer, 2]), // codec_version, context_order
    ]);
    return new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: pda, isSigner: false, isWritable: true },
        { pubkey: this.wallet.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
  }

  private buildWriteInstruction(pda: PublicKey, offset: number, segments: string[], origLen: number, checksum: bigint): TransactionInstruction {
    const offsetBuf = Buffer.allocUnsafe(4); offsetBuf.writeUInt32LE(offset);
    const lenBuf = Buffer.allocUnsafe(4); lenBuf.writeUInt32LE(segments.length);
    const segBufs = segments.map(s => {
      const n = BigInt(s);
      const b = Buffer.allocUnsafe(16);
      b.writeBigUInt64LE(n & 0xFFFFFFFFFFFFFFFFn, 0);
      b.writeBigUInt64LE(n >> 64n, 8);
      return b;
    });
    const origLenBuf = Buffer.allocUnsafe(8); origLenBuf.writeBigUInt64LE(BigInt(origLen));
    const checksumBuf = Buffer.allocUnsafe(8); checksumBuf.writeBigUInt64LE(checksum);
    const data = Buffer.concat([
      this.disc('write_segments'),
      offsetBuf, lenBuf, ...segBufs,
      origLenBuf, checksumBuf,
    ]);
    return new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: pda,                     isSigner: false, isWritable: true },
        { pubkey: this.wallet.publicKey,   isSigner: true,  isWritable: true },
        { pubkey: TREASURY,                isSigner: false, isWritable: true },
        { pubkey: INCINERATOR,             isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
  }

  private buildFinalizeInstruction(pda: PublicKey): TransactionInstruction {
    return new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: pda,                     isSigner: false, isWritable: true },
        { pubkey: this.wallet.publicKey,   isSigner: true,  isWritable: false },
        { pubkey: TREASURY,                isSigner: false, isWritable: true },
        { pubkey: INCINERATOR,             isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: this.disc('finalize_store'),
    });
  }

  private findBlobOffset(data: Buffer): number {
    // Skip discriminator (8) + fixed fields to find coded_data vec
    // owner(32) + store_id(8) + label_len(4) + label + codec(1) + ctx(1) + segs_used(4) + orig_len(8) + checksum(8) + finalized(1) + bump(1)
    let offset = 8 + 32 + 8;
    const labelLen = data.readUInt32LE(offset);
    offset += 4 + labelLen + 1 + 1 + 4 + 8 + 8 + 1 + 1;
    // coded_data vec: len(4) + data
    const blobLen = data.readUInt32LE(offset);
    return offset + 4; // start of blob content
  }
}
