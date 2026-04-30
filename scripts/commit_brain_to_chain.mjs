#!/usr/bin/env node
/**
 * commit_brain_to_chain.mjs — Agent 001 Brain Auto-Commit
 *
 * Called at session end (/new, /reset, or wisdom_stamp trigger).
 * Encodes + encrypts the current AGENT_001_INDEX.md, compares SHA256
 * to the last committed version, and uploads a new brain version if changed.
 *
 * Cost model:
 *   - No change detected → free (no tx)
 *   - New version → 156 × 100k lamports = ~15.6 XNT (fresh stores, not update_store)
 *   - Pointer store write → 100k lamports = ~0.0001 XNT
 *
 * Usage:
 *   node commit_brain_to_chain.mjs            # auto-detect changes, upload if needed
 *   node commit_brain_to_chain.mjs --force    # force upload even if SHA256 matches
 *   node commit_brain_to_chain.mjs --dry-run  # check only, no tx
 */

import { Connection, PublicKey, Keypair, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';
import { execFileSync, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

// ── CONFIG ────────────────────────────────────────────────────────────────────
const WALLET_KEY_PATH  = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json';
const INDEX_PATH       = '/root/.openclaw/workspace/memory/AGENT_001_INDEX.md';
const ENCODER_BIN      = '/root/.openclaw/workspace/projects/onchain-compress/onchain-compress/encoder-rs/target/release/encode';
const MANIFEST_PATH    = '/root/.agent001/chunks/brain_index_enc.bin.manifest.json';
const LOCAL_BIN_PATH   = '/root/.agent001/chunks/brain_index_enc.bin';
const COMMIT_STATE     = '/root/.agent001/commit_state.json';
const PROGRAM_ID       = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const TREASURY         = new PublicKey('A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK');
const BURN             = new PublicKey('1nc1nerator11111111111111111111111111111111');
const RPC_URL          = 'https://rpc.mainnet.x1.xyz';
const SALT             = Buffer.from('agent001-memory-v3');
const CHUNK_BYTES      = 7680;

// ── FLAGS ─────────────────────────────────────────────────────────────────────
const FORCE    = process.argv.includes('--force');
const DRY_RUN  = process.argv.includes('--dry-run');

// ── HELPERS ───────────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function disc(name) {
  return createHash('sha256').update('global:' + name).digest().slice(0, 8);
}
function u64(n) {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}
function strEnc(s) {
  const sb = Buffer.from(s, 'utf8');
  const lb = Buffer.allocUnsafe(4);
  lb.writeUInt32LE(sb.length);
  return Buffer.concat([lb, sb]);
}

function getStorePDA(owner, storeId) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64LE(BigInt(storeId));
  return PublicKey.findProgramAddressSync(
    [Buffer.from('store'), owner.toBytes(), buf],
    PROGRAM_ID
  );
}

async function sendWithRetry(conn, tx, signers, retries = 4) {
  for (let i = 0; i < retries; i++) {
    try {
      return await sendAndConfirmTransaction(conn, tx, signers, { commitment: 'confirmed' });
    } catch (e) {
      if (i < retries - 1) {
        const wait = 1500 * (i + 1);
        console.log(`  Retry ${i + 1} after ${wait}ms (${e.message.slice(0, 60)})...`);
        await sleep(wait);
      } else throw e;
    }
  }
}

// ── WRITE ONE STORE ───────────────────────────────────────────────────────────
const SEGS_PER_TX = 10;
const SEG = 16;

async function writeOneStore(conn, wallet, data, storeId, label, origLen, checksum) {
  const [pda] = getStorePDA(wallet.publicKey, storeId);
  const padded = Buffer.alloc(Math.ceil(data.length / SEG) * SEG, 0);
  data.copy(padded);

  // Init
  const existing = await conn.getAccountInfo(pda);
  if (!existing) {
    const initData = Buffer.concat([disc('initialize_store'), u64(storeId), strEnc(label.slice(0, 60)), Buffer.from([3, 0, 1])]);
    const initIx = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: pda,                    isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey,        isSigner: true,  isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: initData,
    });
    await sendWithRetry(conn, new Transaction().add(initIx), [wallet]);
    await sleep(1200);
  }

  // Write segments
  for (let i = 0; i < padded.length; i += SEGS_PER_TX * SEG) {
    const slice = padded.slice(i, i + SEGS_PER_TX * SEG);
    const segs = [];
    for (let j = 0; j < slice.length; j += SEG) {
      const s = Buffer.alloc(SEG, 0);
      slice.slice(j, j + SEG).copy(s);
      segs.push(s);
    }
    const offset = i / SEG;
    const writeData = Buffer.concat([
      disc('write_segments'),
      u64(storeId),
      Buffer.from([segs.length]),
      ...segs,
      u64(offset),
    ]);
    const writeIx = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: pda,                    isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey,        isSigner: true,  isWritable: true },
        { pubkey: TREASURY,               isSigner: false, isWritable: true },
        { pubkey: BURN,                   isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: writeData,
    });
    await sendWithRetry(conn, new Transaction().add(writeIx), [wallet]);
    await sleep(400);
  }

  // Finalize
  const origLenBuf = Buffer.allocUnsafe(8);
  origLenBuf.writeBigUInt64LE(BigInt(origLen));
  const checksumBuf = Buffer.from(checksum, 'hex');
  const finalData = Buffer.concat([disc('finalize_store'), u64(storeId), origLenBuf, checksumBuf]);
  const finalIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: pda,                    isSigner: false, isWritable: true },
      { pubkey: wallet.publicKey,        isSigner: true,  isWritable: true },
      { pubkey: TREASURY,               isSigner: false, isWritable: true },
      { pubkey: BURN,                   isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: finalData,
  });
  await sendWithRetry(conn, new Transaction().add(finalIx), [wallet]);
  return pda.toBase58();
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log('🧠 Agent 001 — Brain Auto-Commit');
  if (DRY_RUN) console.log('   [DRY RUN — no transactions will be sent]');
  if (FORCE)   console.log('   [FORCE — uploading regardless of SHA256 match]');

  // 1. Load wallet + derive AES key
  const keyData  = JSON.parse(fs.readFileSync(WALLET_KEY_PATH, 'utf8'));
  const keyBytes = Buffer.from(keyData);
  const wallet   = Keypair.fromSecretKey(new Uint8Array(keyData));
  const aesKey   = createHash('sha256').update(keyBytes).update(SALT).digest('hex');
  console.log(`\n   Wallet: ${wallet.publicKey.toBase58()}`);

  // 2. Read current AGENT_001_INDEX.md and hash it
  if (!fs.existsSync(INDEX_PATH)) {
    console.log('   ❌ AGENT_001_INDEX.md not found — nothing to commit');
    process.exit(0);
  }
  const indexContent = fs.readFileSync(INDEX_PATH, 'utf8');
  const currentHash  = createHash('sha256').update(indexContent).digest('hex');
  console.log(`\n[1] Current index SHA256: ${currentHash.slice(0, 16)}...`);
  console.log(`    Size: ${(indexContent.length / 1024).toFixed(1)} KB`);

  // 3. Load commit state — check if this hash is already on chain
  let commitState = { lastHash: null, lastUploadAt: null, manifestPath: MANIFEST_PATH };
  if (fs.existsSync(COMMIT_STATE)) {
    commitState = { ...commitState, ...JSON.parse(fs.readFileSync(COMMIT_STATE, 'utf8')) };
  }

  if (!FORCE && commitState.lastHash === currentHash) {
    console.log('\n✅ No changes detected — brain index is already current on chain.');
    console.log(`   Last committed: ${commitState.lastUploadAt || 'unknown'}`);
    process.exit(0);
  }

  if (commitState.lastHash && commitState.lastHash !== currentHash) {
    console.log(`\n   Change detected vs last commit (${commitState.lastHash.slice(0, 16)}...)`);
  } else if (!commitState.lastHash) {
    console.log('\n   No prior commit state found — treating as first commit');
  }

  if (DRY_RUN) {
    console.log('\n[DRY RUN] Would encode + upload new brain version.');
    console.log('   Run without --dry-run to execute.');
    process.exit(0);
  }

  // 4. Encode + encrypt current index
  console.log('\n[2] Encoding + encrypting AGENT_001_INDEX.md...');
  const tmpIn  = path.join(os.tmpdir(), `agent001_commit_${Date.now()}.txt`);
  const tmpOut = tmpIn + '.bin';
  fs.writeFileSync(tmpIn, indexContent, 'utf8');

  try {
    const encResult = spawnSync(ENCODER_BIN, [tmpIn, '--output', tmpOut, '--encrypt', aesKey], { timeout: 120000 });
    if (encResult.status !== 0) {
      console.error('   ❌ Encoder failed:', encResult.stderr?.toString());
      process.exit(1);
    }
    const compressed = fs.readFileSync(tmpOut);
    const fileHash   = createHash('sha256').update(compressed).digest();
    const baseStoreId = fileHash.readBigUInt64LE(0);
    const sha256hex  = compressed.slice(9, 41).toString('hex');
    const origLen    = Number(compressed.readBigUInt64LE(1));

    console.log(`   Compressed: ${compressed.length.toLocaleString()} bytes → base store ID: ${baseStoreId}`);

    // Split into chunks
    const chunks = [];
    for (let i = 0; i < compressed.length; i += CHUNK_BYTES) {
      chunks.push(compressed.slice(i, i + CHUNK_BYTES));
    }
    console.log(`   Chunks: ${chunks.length}`);

    // Check balance
    const conn = new Connection(RPC_URL, 'confirmed');
    const bal  = await conn.getBalance(wallet.publicKey);
    const costLamports = chunks.length * 100_000 + 100_000; // 100k per store + buffer
    console.log(`\n[3] Treasury balance: ${(bal / 1e9).toFixed(4)} XNT`);
    console.log(`    Estimated cost:    ${(costLamports / 1e9).toFixed(4)} XNT (${chunks.length} stores × 0.0001 XNT)`);

    if (bal < costLamports) {
      console.error(`   ❌ Insufficient balance — need ${(costLamports/1e9).toFixed(4)} XNT, have ${(bal/1e9).toFixed(4)} XNT`);
      process.exit(1);
    }

    // 5. Upload all chunks
    console.log(`\n[4] Uploading ${chunks.length} chunks to chain...`);
    const manifestChunks = [];
    const label = 'agent001-brain-index-v1';

    for (let i = 0; i < chunks.length; i++) {
      const storeId = baseStoreId + BigInt(i);
      // Check if already exists (idempotent)
      const [pda] = getStorePDA(wallet.publicKey, storeId);
      const existing = await conn.getAccountInfo(pda);
      if (existing) {
        process.stdout.write('✓');
        manifestChunks.push({ index: i + 1, store_id: storeId.toString(), pda: pda.toBase58(), size: chunks[i].length });
        continue;
      }
      const pdaAddr = await writeOneStore(conn, wallet, chunks[i], storeId, label, origLen, sha256hex);
      manifestChunks.push({ index: i + 1, store_id: storeId.toString(), pda: pdaAddr, size: chunks[i].length });
      process.stdout.write('.');
      // Throttle between chunks
      if (i < chunks.length - 1) await sleep(800);
    }

    console.log(`\n   All ${chunks.length} chunks uploaded ✅`);

    // 6. Save updated local bin + manifest
    fs.copyFileSync(tmpOut, LOCAL_BIN_PATH);
    const newManifest = {
      label,
      bin_file: LOCAL_BIN_PATH,
      original_length: origLen.toString(),
      compressed_total: compressed.length,
      encrypted: true,
      codec: 'v3',
      chunk_count: chunks.length,
      chunk_bytes: CHUNK_BYTES,
      chunks: manifestChunks,
      timestamp: new Date().toISOString(),
    };
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(newManifest, null, 2));

    // 7. Update commit state
    commitState.lastHash      = currentHash;
    commitState.lastUploadAt  = new Date().toISOString();
    commitState.manifestPath  = MANIFEST_PATH;
    commitState.chunkCount    = chunks.length;
    commitState.baseStoreId   = baseStoreId.toString();
    fs.writeFileSync(COMMIT_STATE, JSON.stringify(commitState, null, 2));

    console.log(`\n✅ Brain committed to chain`);
    console.log(`   ${chunks.length} stores | ${(compressed.length/1024).toFixed(1)} KB | SHA256: ${currentHash.slice(0,16)}...`);
    console.log(`   Manifest: ${MANIFEST_PATH}`);
    console.log(`   State:    ${COMMIT_STATE}`);

  } finally {
    if (fs.existsSync(tmpIn))  fs.unlinkSync(tmpIn);
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  }
}

main().catch(err => {
  console.error('\n❌ Brain commit failed:', err.message);
  process.exit(1);
});
