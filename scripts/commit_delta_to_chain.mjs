#!/usr/bin/env node
/**
 * commit_delta_to_chain.mjs — Agent 001 Delta Chain Commit
 *
 * Instead of re-uploading the full 156-store brain every session,
 * this script computes what CHANGED since the last commit and writes
 * only a single small delta store to chain — linked back to the previous
 * version via prev_store_id.
 *
 * Version chain:
 *   Genesis (v1, 156 stores) → Delta (v2, 1 store) → Delta (v3, 1 store) → ...
 *   $9.38 one-time              ~$0.06/session         ~$0.06/session
 *
 * On recall, startup_chain_recall.mjs loads genesis + applies all deltas.
 *
 * Delta format (JSON, encrypted, compressed):
 *   {
 *     "type": "delta",
 *     "version": 2,
 *     "prev_store_id": "8024799466156256411",   // genesis base store ID
 *     "timestamp": "2026-04-30T09:20:00Z",
 *     "session_date": "2026-04-30",
 *     "changes": [
 *       { "op": "replace_section", "section": "## ACTIVE TASKS", "content": "..." },
 *       { "op": "append_section",  "section": "## SESSION UPDATE — 2026-04-30", "content": "..." },
 *       { "op": "replace_section", "section": "## KEY DECISIONS", "content": "..." }
 *     ],
 *     "full_sha256": "abc123..."   // SHA256 of full index after applying this delta
 *   }
 *
 * Usage:
 *   node commit_delta_to_chain.mjs              # auto-detect changes, commit delta
 *   node commit_delta_to_chain.mjs --dry-run    # check only, no tx
 *   node commit_delta_to_chain.mjs --force      # commit even if no changes detected
 *   node commit_delta_to_chain.mjs --full       # force full 156-store re-upload (use rarely)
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
const DELTA_STATE_PATH = '/root/.agent001/delta_chain.json';
const GENESIS_MANIFEST = '/root/.agent001/chunks/brain_index_enc.bin.manifest.json';
const PROGRAM_ID       = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const TREASURY         = new PublicKey('A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK');
const BURN             = new PublicKey('1nc1nerator11111111111111111111111111111111');
const RPC_URL          = 'https://rpc.mainnet.x1.xyz';
const SALT             = Buffer.from('agent001-memory-v3');
const CHUNK_BYTES      = 7680;
const SEG              = 16;
const SEGS_PER_TX      = 10;

// ── FLAGS ─────────────────────────────────────────────────────────────────────
const DRY_RUN  = process.argv.includes('--dry-run');
const FORCE    = process.argv.includes('--force');
const FULL     = process.argv.includes('--full');   // emergency full re-upload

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
        console.log(`  Retry ${i + 1}/${retries} after ${wait}ms...`);
        await sleep(wait);
      } else throw e;
    }
  }
}

// ── DELTA COMPUTATION ─────────────────────────────────────────────────────────
/**
 * Compute a section-level diff between two index files.
 * Sections are delimited by "## " headers.
 * Returns array of { op, section, content } changes.
 */
function computeDelta(oldContent, newContent) {
  function parseSections(text) {
    const sections = {};
    const lines = text.split('\n');
    let current = '__preamble__';
    let buf = [];
    for (const line of lines) {
      if (line.startsWith('## ')) {
        sections[current] = buf.join('\n');
        current = line;
        buf = [line];
      } else {
        buf.push(line);
      }
    }
    sections[current] = buf.join('\n');
    return sections;
  }

  const oldSections = parseSections(oldContent);
  const newSections = parseSections(newContent);
  const changes = [];

  // Find changed/new sections
  for (const [section, content] of Object.entries(newSections)) {
    if (!(section in oldSections)) {
      changes.push({ op: 'add_section', section, content });
    } else if (oldSections[section] !== content) {
      changes.push({ op: 'replace_section', section, content });
    }
  }

  // Find deleted sections
  for (const section of Object.keys(oldSections)) {
    if (!(section in newSections)) {
      changes.push({ op: 'delete_section', section });
    }
  }

  return changes;
}

/**
 * Apply a delta to reconstruct the full index content.
 */
function applyDelta(baseContent, delta) {
  function parseSections(text) {
    const sections = new Map();
    const order = [];
    const lines = text.split('\n');
    let current = '__preamble__';
    let buf = [];
    for (const line of lines) {
      if (line.startsWith('## ')) {
        sections.set(current, buf.join('\n'));
        order.push(current);
        current = line;
        buf = [line];
      } else {
        buf.push(line);
      }
    }
    sections.set(current, buf.join('\n'));
    order.push(current);
    return { sections, order };
  }

  const { sections, order } = parseSections(baseContent);

  for (const change of delta.changes) {
    if (change.op === 'replace_section') {
      sections.set(change.section, change.content);
    } else if (change.op === 'add_section') {
      if (!sections.has(change.section)) order.push(change.section);
      sections.set(change.section, change.content);
    } else if (change.op === 'delete_section') {
      sections.delete(change.section);
    }
  }

  return order.filter(s => sections.has(s)).map(s => sections.get(s)).join('\n');
}

// ── WRITE ONE STORE ───────────────────────────────────────────────────────────
async function writeOneStore(conn, wallet, data, storeId, label, origLen, sha256hex) {
  const [pda] = getStorePDA(wallet.publicKey, storeId);
  const padded = Buffer.alloc(Math.ceil(data.length / SEG) * SEG, 0);
  data.copy(padded);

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
      disc('write_segments'), u64(storeId),
      Buffer.from([segs.length]), ...segs, u64(offset),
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

  const origLenBuf = Buffer.allocUnsafe(8);
  origLenBuf.writeBigUInt64LE(BigInt(origLen));
  const checksumBuf = Buffer.from(sha256hex, 'hex');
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
  console.log('🧠 Agent 001 — Delta Chain Commit');
  if (DRY_RUN) console.log('   [DRY RUN]');
  if (FORCE)   console.log('   [FORCE]');
  if (FULL)    console.log('   [FULL RE-UPLOAD]');

  // Load wallet + AES key
  const keyData  = JSON.parse(fs.readFileSync(WALLET_KEY_PATH, 'utf8'));
  const keyBytes = Buffer.from(keyData);
  const wallet   = Keypair.fromSecretKey(new Uint8Array(keyData));
  const aesKey   = createHash('sha256').update(keyBytes).update(SALT).digest('hex');
  console.log(`\n   Wallet: ${wallet.publicKey.toBase58()}`);

  // Read current index
  if (!fs.existsSync(INDEX_PATH)) {
    console.log('   ❌ AGENT_001_INDEX.md not found'); process.exit(0);
  }
  const currentContent = fs.readFileSync(INDEX_PATH, 'utf8');
  const currentHash    = createHash('sha256').update(currentContent).digest('hex');
  console.log(`\n[1] Current index: ${(currentContent.length/1024).toFixed(1)} KB | SHA256: ${currentHash.slice(0,16)}...`);

  // Load delta chain state
  let chainState = {
    genesis_base_store_id: null,
    genesis_sha256: null,
    genesis_content_path: null,
    last_hash: null,
    last_store_id: null,
    last_version: 0,
    deltas: [],   // array of { version, store_id, pda, timestamp, sha256_after }
  };

  if (fs.existsSync(DELTA_STATE_PATH)) {
    chainState = { ...chainState, ...JSON.parse(fs.readFileSync(DELTA_STATE_PATH, 'utf8')) };
  } else if (fs.existsSync(GENESIS_MANIFEST)) {
    // Bootstrap from existing genesis upload
    const manifest = JSON.parse(fs.readFileSync(GENESIS_MANIFEST, 'utf8'));
    const firstChunk = manifest.chunks[0];
    const baseStoreId = BigInt(firstChunk.store_id) - BigInt(firstChunk.index - 1);
    chainState.genesis_base_store_id = baseStoreId.toString();
    chainState.last_version = 1;
    console.log(`\n   Bootstrapped from genesis: base store ID ${baseStoreId}`);
  }

  console.log(`   Chain version: ${chainState.last_version} | Deltas: ${chainState.deltas.length}`);

  // Check if anything changed
  if (!FORCE && !FULL && chainState.last_hash === currentHash) {
    console.log('\n✅ No changes — brain is current. Nothing to commit.');
    process.exit(0);
  }

  if (DRY_RUN) {
    if (FULL) {
      console.log(`\n[DRY RUN] Would do full re-upload (~156 stores, ~15.6 XNT)`);
    } else {
      // Compute delta size estimate
      const lastContent = chainState.genesis_content_path && fs.existsSync(chainState.genesis_content_path)
        ? fs.readFileSync(chainState.genesis_content_path, 'utf8')
        : currentContent; // fallback: compare to self = empty delta
      const changes = computeDelta(lastContent, currentContent);
      const deltaJson = JSON.stringify({ type: 'delta', changes });
      const storeCount = Math.ceil(deltaJson.length / CHUNK_BYTES) || 1;
      console.log(`\n[DRY RUN] Delta: ${changes.length} section changes | ~${(deltaJson.length/1024).toFixed(1)} KB | ~${storeCount} store(s)`);
      console.log(`   Estimated cost: ~${(storeCount * 0.0001).toFixed(4)} XNT ($${(storeCount * 0.0001 * 0.60).toFixed(4)})`);
    }
    process.exit(0);
  }

  const conn = new Connection(RPC_URL, 'confirmed');
  const newVersion = chainState.last_version + 1;

  if (FULL) {
    // ── FULL RE-UPLOAD (emergency / explicit request) ─────────────────────
    console.log(`\n[FULL] Re-uploading complete brain as version ${newVersion}...`);
    // Delegate to commit_brain_to_chain.mjs --force
    const result = spawnSync('node', [
      path.join(path.dirname(new URL(import.meta.url).pathname), 'commit_brain_to_chain.mjs'),
      '--force'
    ], { stdio: 'inherit' });
    if (result.status !== 0) { console.error('Full re-upload failed'); process.exit(1); }

    // Update chain state after full upload
    chainState.last_hash    = currentHash;
    chainState.last_version = newVersion;
    chainState.deltas       = []; // reset delta chain — new genesis
    fs.writeFileSync(DELTA_STATE_PATH, JSON.stringify(chainState, null, 2));
    process.exit(0);
  }

  // ── DELTA COMMIT ──────────────────────────────────────────────────────────
  // Load last known content for diffing
  let lastContent = '';
  if (chainState.genesis_content_path && fs.existsSync(chainState.genesis_content_path)) {
    lastContent = fs.readFileSync(chainState.genesis_content_path, 'utf8');
  } else {
    // No prior content stored locally — save current as baseline, no delta needed this time
    console.log('\n   No prior content baseline found — saving current as baseline.');
    const baselinePath = '/root/.agent001/genesis_content.txt';
    fs.writeFileSync(baselinePath, currentContent, 'utf8');
    chainState.genesis_content_path = baselinePath;
    chainState.genesis_sha256 = currentHash;
    chainState.last_hash = currentHash;
    fs.writeFileSync(DELTA_STATE_PATH, JSON.stringify(chainState, null, 2));
    console.log('✅ Baseline saved. Next session will produce a real delta.');
    process.exit(0);
  }

  // Compute delta
  console.log('\n[2] Computing delta...');
  const changes = computeDelta(lastContent, currentContent);
  if (changes.length === 0 && !FORCE) {
    console.log('   No section changes detected.');
    chainState.last_hash = currentHash;
    fs.writeFileSync(DELTA_STATE_PATH, JSON.stringify(chainState, null, 2));
    process.exit(0);
  }
  console.log(`   ${changes.length} section(s) changed:`);
  for (const c of changes) console.log(`   ${c.op}: ${c.section.slice(0, 60)}`);

  // Build delta payload
  const deltaPayload = {
    type:           'agent001-delta',
    version:        newVersion,
    prev_store_id:  chainState.last_store_id || chainState.genesis_base_store_id,
    timestamp:      new Date().toISOString(),
    session_date:   new Date().toISOString().slice(0, 10),
    changes,
    full_sha256:    currentHash,
    prev_sha256:    chainState.last_hash,
  };
  const deltaJson = JSON.stringify(deltaPayload);
  console.log(`\n[3] Delta payload: ${(deltaJson.length / 1024).toFixed(1)} KB`);

  // Encode + encrypt delta
  const tmpIn  = path.join(os.tmpdir(), `agent001_delta_${Date.now()}.json`);
  const tmpOut = tmpIn + '.bin';
  fs.writeFileSync(tmpIn, deltaJson, 'utf8');

  let compressed;
  try {
    const enc = spawnSync(ENCODER_BIN, [tmpIn, '--output', tmpOut, '--encrypt', aesKey], { timeout: 60000 });
    if (enc.status !== 0) { console.error('Encoder failed:', enc.stderr?.toString()); process.exit(1); }
    compressed = fs.readFileSync(tmpOut);
  } finally {
    if (fs.existsSync(tmpIn))  fs.unlinkSync(tmpIn);
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  }

  const fileHash    = createHash('sha256').update(compressed).digest();
  const storeId     = fileHash.readBigUInt64LE(0);
  const sha256hex   = compressed.slice(9, 41).toString('hex');
  const origLen     = Number(compressed.readBigUInt64LE(1));
  const chunkCount  = Math.ceil(compressed.length / CHUNK_BYTES);
  console.log(`   Compressed: ${compressed.length} bytes | ${chunkCount} chunk(s) | store ID: ${storeId}`);

  // Cost check
  const bal = await conn.getBalance(wallet.publicKey);
  const costLamports = chunkCount * 100_000 + 50_000;
  console.log(`\n[4] Balance: ${(bal/1e9).toFixed(4)} XNT | Cost: ~${(costLamports/1e9).toFixed(6)} XNT ($${(costLamports/1e9*0.60).toFixed(4)})`);
  if (bal < costLamports) { console.error('❌ Insufficient balance'); process.exit(1); }

  // Upload delta chunks
  console.log(`\n[5] Uploading ${chunkCount} delta chunk(s)...`);
  const label = `agent001-delta-v${newVersion}`;
  const pdas  = [];

  for (let i = 0; i < chunkCount; i++) {
    const chunkStoreId = storeId + BigInt(i);
    const chunk = compressed.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
    const pda   = await writeOneStore(conn, wallet, chunk, chunkStoreId, label, origLen, sha256hex);
    pdas.push(pda);
    process.stdout.write('✅');
    if (i < chunkCount - 1) await sleep(800);
  }
  console.log('');

  // Update delta chain state
  chainState.last_hash    = currentHash;
  chainState.last_version = newVersion;
  chainState.last_store_id = storeId.toString();
  chainState.deltas.push({
    version:    newVersion,
    store_id:   storeId.toString(),
    store_id_count: chunkCount,
    pdas,
    timestamp:  new Date().toISOString(),
    sha256_after: currentHash,
    changes_count: changes.length,
  });

  // Update baseline content for next diff
  const baselinePath = chainState.genesis_content_path || '/root/.agent001/genesis_content.txt';
  fs.writeFileSync(baselinePath, currentContent, 'utf8');
  chainState.genesis_content_path = baselinePath;
  fs.writeFileSync(DELTA_STATE_PATH, JSON.stringify(chainState, null, 2));

  const costXnt = (costLamports / 1e9).toFixed(6);
  const costUsd = (costLamports / 1e9 * 0.60).toFixed(4);
  console.log(`\n✅ Delta v${newVersion} committed to chain`);
  console.log(`   ${changes.length} sections | ${chunkCount} store(s) | ${costXnt} XNT ($${costUsd})`);
  console.log(`   PDA: ${pdas[0]}`);
  console.log(`   Chain: ${chainState.deltas.length} delta(s) since genesis`);
}

main().catch(err => {
  console.error('\n❌ Delta commit failed:', err.message);
  process.exit(1);
});
