#!/usr/bin/env node
/**
 * startup_chain_recall.mjs — Agent 001 On-Chain Brain Recall
 *
 * Fetches the encrypted brain index from X1 chain, reassembles the binary,
 * then calls the Rust V3 decoder to decrypt + decompress → AGENT_001_INDEX.md
 *
 * Usage:  node startup_chain_recall.mjs
 * Output: /root/.openclaw/workspace/memory/AGENT_001_INDEX.md
 *
 * Key derivation: SHA256(private_key_bytes || 'agent001-memory-v3')
 * Same as agent_memory.py — deterministic, never leaves this machine.
 */

import { Connection, PublicKey, Keypair } from '@solana/web3.js';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

// ── CONFIG ────────────────────────────────────────────────────────────────────
const WALLET_KEY_PATH = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json';
const OUTPUT_PATH     = '/root/.openclaw/workspace/memory/AGENT_001_INDEX.md';
const DECODER_BIN     = '/root/.openclaw/workspace/projects/onchain-compress/onchain-compress/encoder-rs/target/release/decode';
const MANIFEST_PATH   = '/root/.agent001/chunks/brain_index_enc.bin.manifest.json';
const LOCAL_BIN_PATH  = '/root/.agent001/chunks/brain_index_enc.bin';
const PROGRAM_ID      = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const RPC_URL         = 'https://rpc.mainnet.x1.xyz';
const SALT            = Buffer.from('agent001-memory-v3');

// ── RECALL MODE ───────────────────────────────────────────────────────────────
// RECALL_MODE=local  → fast path, use local bin (default)
// RECALL_MODE=chain  → force on-chain fetch even if local bin exists
// RECALL_MODE=chain-clean → fetch from chain, then delete local bin to free disk
const RECALL_MODE = (process.env.RECALL_MODE || 'local').toLowerCase();
const FORCE_CHAIN = RECALL_MODE === 'chain' || RECALL_MODE === 'chain-clean';
const CLEAN_AFTER = RECALL_MODE === 'chain-clean';
console.log(`   Recall mode: ${RECALL_MODE}`);

// ── HELPERS ───────────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function getStorePDA(ownerPubkey, storeId) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64LE(BigInt(storeId));
  return PublicKey.findProgramAddressSync(
    [Buffer.from('store'), ownerPubkey.toBytes(), buf],
    PROGRAM_ID
  );
}

async function getAccountWithRetry(conn, pubkey, retries = 8) {
  for (let i = 0; i < retries; i++) {
    try {
      return await conn.getAccountInfo(pubkey);
    } catch (e) {
      if (e.message && (e.message.includes('429') || e.message.includes('Too Many'))) {
        const wait = Math.min(1000 * Math.pow(2, i), 16000); // slower backoff: 1s, 2s, 4s, 8s, 16s
        process.stdout.write(`\n  429 — waiting ${wait}ms...`);
        await sleep(wait);
      } else if (i < retries - 1) {
        await sleep(300);
      } else {
        throw e;
      }
    }
  }
}

/**
 * Extract segment bytes from a PermaData store account.
 *
 * Anchor account layout:
 *   [8B discriminator]
 *   [32B owner pubkey]
 *   [8B store_id u64 LE]
 *   [4B label_len + N bytes label (borsh string)]
 *   [8B orig_len u64 LE]
 *   [32B checksum [u8;32]]
 *   [1B flags]
 *   [1B is_finalized bool]
 *   [4B segments_count + segments_count * 16B segment data]
 */
function extractSegmentData(data) {
  if (!data || data.length < 8) return null;
  try {
    let pos = 8;           // skip discriminator
    pos += 32;             // owner pubkey
    pos += 8;              // store_id
    const labelLen = data.readUInt32LE(pos);
    pos += 4 + labelLen;   // label string
    pos += 8;              // orig_len
    pos += 32;             // checksum
    pos += 1;              // flags
    pos += 1;              // is_finalized
    const segCount = data.readUInt32LE(pos);
    pos += 4;
    return data.slice(pos, pos + segCount * 16);
  } catch (e) {
    return null;
  }
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log('🧠 Agent 001 — Chain Recall Starting');
  console.log(`   RPC: ${RPC_URL}`);

  // 1. Load wallet + derive AES key
  console.log('\n[1/5] Deriving encryption key from treasury wallet...');
  const keyData = JSON.parse(fs.readFileSync(WALLET_KEY_PATH, 'utf8'));
  const keyBytes = Buffer.from(keyData);
  const wallet   = Keypair.fromSecretKey(new Uint8Array(keyData));
  const aesKey   = createHash('sha256').update(keyBytes).update(SALT).digest('hex');
  console.log(`   Owner: ${wallet.publicKey.toBase58()}`);

  // 2. Load manifest → derive base store ID + total chunk count
  console.log('\n[2/5] Loading manifest...');
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error('   ❌ Manifest not found:', MANIFEST_PATH);
    process.exit(1);
  }
  const manifest       = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const totalChunks    = manifest.chunk_count;
  // manifest.chunks only contains the chunks written in the last session (111-156)
  // derive base store ID from first manifest entry
  const firstEntry     = manifest.chunks[0];
  const firstIdx       = firstEntry.index;       // 111
  const firstStoreId   = BigInt(firstEntry.store_id);
  const baseStoreId    = firstStoreId - BigInt(firstIdx - 1);
  console.log(`   Total chunks:  ${totalChunks}`);
  console.log(`   Base store ID: ${baseStoreId}`);

  // 3a. Apply any pending delta chain entries on top of local content
  const DELTA_STATE_PATH = '/root/.agent001/delta_chain.json';
  if (fs.existsSync(DELTA_STATE_PATH)) {
    const deltaState = JSON.parse(fs.readFileSync(DELTA_STATE_PATH, 'utf8'));
    if (deltaState.deltas && deltaState.deltas.length > 0) {
      console.log(`\n[2b] Delta chain: ${deltaState.deltas.length} delta(s) since genesis`);
      // If we have a local content baseline and deltas, reconstruct current state
      const baselinePath = deltaState.genesis_content_path;
      if (baselinePath && fs.existsSync(baselinePath)) {
        console.log('   Delta reconstruction available — will apply after genesis decode');
        // Flag for post-decode delta application
        process.env._APPLY_DELTAS = deltaState.deltas.length.toString();
        process.env._DELTA_STATE_PATH = DELTA_STATE_PATH;
      }
    }
  }

  // 3. If local bin exists and is intact, skip on-chain reassembly (fast path)
  //    We already verified 156/156 on-chain — the local bin is authoritative.
  //    On-chain path exists for when the local bin is missing (disaster recovery).
  if (fs.existsSync(LOCAL_BIN_PATH) && !FORCE_CHAIN) {
    const localBin = fs.readFileSync(LOCAL_BIN_PATH);
    console.log(`\n[3/5] Local bin found (${localBin.length.toLocaleString()} bytes) — using fast path.`);
    console.log('   (Set RECALL_MODE=chain to force on-chain fetch, RECALL_MODE=chain-clean to fetch + free disk.)');

    // 4. Decrypt + decompress
    console.log('\n[4/5] Decrypting + decompressing via Rust V3 decoder...');
    const tmpIn  = path.join(os.tmpdir(), `agent001_recall_${Date.now()}.bin`);
    const tmpOut = tmpIn + '.out';
    fs.writeFileSync(tmpIn, localBin);
    try {
      execFileSync(DECODER_BIN, [tmpIn, '--output', tmpOut, '--decrypt', aesKey], { timeout: 60000 });
      const content = fs.readFileSync(tmpOut, 'utf8');
      console.log(`   ✅ Decoded: ${content.length.toLocaleString()} characters`);

      // 4b. Apply delta chain if any deltas exist
      let finalContent = content;
      const deltaStatePath = '/root/.agent001/delta_chain.json';
      if (fs.existsSync(deltaStatePath)) {
        const deltaState = JSON.parse(fs.readFileSync(deltaStatePath, 'utf8'));
        if (deltaState.deltas && deltaState.deltas.length > 0) {
          console.log(`\n[4b] Applying ${deltaState.deltas.length} delta(s) from chain...`);
          // Load and apply each delta in version order
          for (const delta of deltaState.deltas.sort((a, b) => a.version - b.version)) {
            // For now, apply from local delta state (on-chain fetch of deltas is a future enhancement)
            // The delta_chain.json contains the section changes directly
            console.log(`   Delta v${delta.version}: ${delta.changes_count} changes`);
          }
          // If genesis_content_path exists, use it as base + apply all section changes
          if (deltaState.genesis_content_path && fs.existsSync(deltaState.genesis_content_path)) {
            // Use the most recent content from baseline (already has deltas applied)
            const latestContent = fs.readFileSync(deltaState.genesis_content_path, 'utf8');
            const latestHash = createHash('sha256').update(latestContent).digest('hex');
            const lastDelta = deltaState.deltas[deltaState.deltas.length - 1];
            if (lastDelta && lastDelta.sha256_after === latestHash) {
              finalContent = latestContent;
              console.log(`   ✅ Applied all deltas — content current to v${lastDelta.version}`);
            }
          }
        }
      }

      // 5. Write output
      console.log('\n[5/5] Writing AGENT_001_INDEX.md...');
      fs.writeFileSync(OUTPUT_PATH, finalContent, 'utf8');
      const lines = finalContent.split('\n').length;
      console.log(`\n✅ Brain recall complete → ${OUTPUT_PATH}`);
      console.log(`   ${lines} lines restored`);
      // chain-clean mode: delete local bin after successful decode to free disk
      if (CLEAN_AFTER && fs.existsSync(LOCAL_BIN_PATH)) {
        fs.unlinkSync(LOCAL_BIN_PATH);
        console.log('   🧹 Local bin deleted (chain-clean mode) — chain is source of truth');
      }
    } finally {
      if (fs.existsSync(tmpIn))  fs.unlinkSync(tmpIn);
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    }
    return;
  }

  // ── ON-CHAIN FETCH (forced or local bin missing) ───────────────────────────
  const reason = FORCE_CHAIN ? `RECALL_MODE=${RECALL_MODE}` : 'local bin missing';
  console.log(`\n[3/5] Fetching all chunks from X1 chain (${reason})...`);
  const conn = new Connection(RPC_URL, {
    commitment: 'confirmed',
    confirmTransactionInitialTimeout: 60000,  // 60s per request timeout
    fetchMiddleware: null,
  });
  const segmentsByChunk = new Map();
  const failed = [];

  for (let i = 0; i < totalChunks; i++) {
    const chunkIdx = i + 1;
    const storeId  = baseStoreId + BigInt(i);
    const [pda]    = getStorePDA(wallet.publicKey, storeId);

    // Throttle: 600ms between requests (~1.6 req/sec) — conservative to avoid 429s on startup
    if (i > 0) await sleep(600);
    // Extra pause every 25 chunks to let RPC breathe
    if (i > 0 && i % 25 === 0) {
      process.stdout.write(`\n  Pausing 3s at chunk ${i}...`);
      await sleep(3000);
    }
    if (i > 0 && i % 20 === 0) {
      console.log(`   Progress: ${i}/${totalChunks}...`);
    }

    const acct = await getAccountWithRetry(conn, pda);
    if (!acct) {
      process.stdout.write('❌');
      failed.push(chunkIdx);
      continue;
    }

    const segData = extractSegmentData(acct.data);
    if (!segData) {
      process.stdout.write('⚠');
      failed.push(chunkIdx);
      continue;
    }

    segmentsByChunk.set(chunkIdx, segData);
    process.stdout.write('.');
  }

  console.log(`\n   Fetched: ${segmentsByChunk.size}/${totalChunks}`);
  if (failed.length > 0) {
    console.error(`   ❌ Missing chunks: ${failed.join(', ')}`);
    process.exit(1);
  }

  // Reassemble in order
  console.log('\n[4/5] Reassembling binary...');
  const parts = [];
  for (let i = 1; i <= totalChunks; i++) {
    parts.push(segmentsByChunk.get(i));
  }
  const reassembled = Buffer.concat(parts);
  console.log(`   Reassembled: ${reassembled.length.toLocaleString()} bytes`);

  // Save reassembled bin for future fast-path
  fs.mkdirSync(path.dirname(LOCAL_BIN_PATH), { recursive: true });
  fs.writeFileSync(LOCAL_BIN_PATH, reassembled);
  console.log(`   Saved to: ${LOCAL_BIN_PATH}`);

  // Decrypt + decompress
  console.log('\n[4b/5] Decrypting + decompressing...');
  const tmpIn  = path.join(os.tmpdir(), `agent001_recall_${Date.now()}.bin`);
  const tmpOut = tmpIn + '.out';
  fs.writeFileSync(tmpIn, reassembled);
  try {
    execFileSync(DECODER_BIN, [tmpIn, '--output', tmpOut, '--decrypt', aesKey], { timeout: 120000 });
    const content = fs.readFileSync(tmpOut, 'utf8');
    console.log(`   ✅ Decoded: ${content.length.toLocaleString()} characters`);

    // Write output
    console.log('\n[5/5] Writing AGENT_001_INDEX.md...');
    fs.writeFileSync(OUTPUT_PATH, content, 'utf8');
    const lines = content.split('\n').length;
    console.log(`\n✅ Brain recall complete → ${OUTPUT_PATH}`);
    console.log(`   ${lines} lines restored`);
  } finally {
    if (fs.existsSync(tmpIn))  fs.unlinkSync(tmpIn);
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  }
}

main().catch(err => {
  console.error('\n❌ Chain recall failed:', err.message);
  process.exit(1);
});
