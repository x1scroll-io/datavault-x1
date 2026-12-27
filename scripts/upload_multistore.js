/**
 * upload_multistore.js — Production-grade multi-store upload for PermaData
 *
 * Features:
 *   - Splits large files across multiple 1024-segment stores (16KB each)
 *   - 40 segments per tx (tested safe limit — no SBF heap panic)
 *   - Retry with exponential backoff (up to 5 attempts per tx)
 *   - Resumable — manifest saved after every confirmed store
 *   - Progress logged to file + stdout
 *
 * Usage: node scripts/upload_multistore.js <bin_file> <label>
 *   e.g.: node scripts/upload_multistore.js websters_dictionary.txt.encoded.bin "Websters-Genesis"
 */

const {Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SystemProgram} = require('@solana/web3.js');
const crypto  = require('crypto');
const fs      = require('fs');
const path    = require('path');

// ── CONFIG ────────────────────────────────────────────────────
const RPC          = 'http://127.0.0.1:18899';
const PROGRAM_ID   = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const WALLET_KEY   = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json';

const SEG_SIZE     = 16;    // bytes per segment (u128)
const MAX_SEGS     = 500;   // max segments per store (program cap — keeps account under SBF heap limit)
const BATCH_SEGS   = 40;    // segments per tx (tested safe — no panic)
const MAX_RETRIES  = 5;     // retries per tx before giving up
const POLL_MS      = 1000;  // confirmation poll interval
const POLL_LIMIT   = 90;    // max polls per tx (~90s timeout)

// ── ARGS ─────────────────────────────────────────────────────
const BIN_FILE  = process.argv[2] || '/root/.openclaw/workspace/projects/datavault-x1/websters_dictionary.txt.encoded.bin';
const BASE_LABEL = process.argv[3] || 'Websters-Genesis';
const MANIFEST_FILE = BIN_FILE + '.multistore.manifest.json';
const LOG_FILE      = BIN_FILE + '.multistore.log';

// ── HELPERS ──────────────────────────────────────────────────
function disc(name) { return crypto.createHash('sha256').update('global:' + name).digest().slice(0, 8); }
function u8(n)  { return Buffer.from([n & 0xff]); }
function u32(n) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n >>> 0); return b; }
function u64(n) { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function str(s) { const sb = Buffer.from(s.slice(0, 60), 'utf8'); const lb = Buffer.allocUnsafe(4); lb.writeUInt32LE(sb.length); return Buffer.concat([lb, sb]); }

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + '\n');
}

function getStorePDA(owner, storeId) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64LE(BigInt(storeId));
  return PublicKey.findProgramAddressSync([Buffer.from('store'), owner.toBytes(), buf], PROGRAM_ID);
}

// Send tx with retry + exponential backoff
async function sendWithRetry(conn, wallet, ix, desc) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const {blockhash} = await conn.getLatestBlockhash('confirmed');
      const tx = new Transaction({recentBlockhash: blockhash, feePayer: wallet.publicKey}).add(ix);
      tx.sign(wallet);
      const sig = await conn.sendRawTransaction(tx.serialize(), {skipPreflight: false, preflightCommitment: 'confirmed'});

      // Poll for confirmation
      for (let p = 0; p < POLL_LIMIT; p++) {
        await new Promise(r => setTimeout(r, POLL_MS));
        const s = await conn.getSignatureStatus(sig);
        if (s && s.value) {
          if (s.value.err) {
            // Get logs for diagnosis
            let logs = '';
            try {
              const txInfo = await conn.getTransaction(sig, {commitment: 'confirmed', maxSupportedTransactionVersion: 1});
              if (txInfo?.meta?.logMessages) logs = txInfo.meta.logMessages.join(' | ');
            } catch(_) {}
            throw new Error(`TX failed: ${JSON.stringify(s.value.err)} | ${logs}`);
          }
          if (s.value.confirmationStatus === 'confirmed' || s.value.confirmationStatus === 'finalized') {
            return sig;
          }
        }
      }
      throw new Error(`Confirmation timeout after ${POLL_LIMIT * POLL_MS / 1000}s`);

    } catch (e) {
      const waitMs = Math.min(2000 * Math.pow(2, attempt - 1), 30000); // 2s, 4s, 8s, 16s, 30s
      if (attempt < MAX_RETRIES) {
        log(`  ⚠️  ${desc} attempt ${attempt}/${MAX_RETRIES} failed: ${e.message.slice(0, 120)} — retrying in ${waitMs/1000}s`);
        await new Promise(r => setTimeout(r, waitMs));
      } else {
        throw new Error(`${desc} failed after ${MAX_RETRIES} attempts: ${e.message}`);
      }
    }
  }
}

// Write one store (up to MAX_SEGS segments)
async function writeStore(conn, wallet, storeId, storeSegs, label, originalLength) {
  const [pda] = getStorePDA(wallet.publicKey, storeId);

  // Check if already on-chain (resume support)
  const existing = await conn.getAccountInfo(pda);
  if (existing) {
    log(`  ✅ Store ${storeId} already on-chain (${pda.toBase58().slice(0,16)}...) — skipping`);
    return pda.toBase58();
  }

  // Pad to segment boundary
  const paddedLen = Math.ceil(storeSegs.length / SEG_SIZE) * SEG_SIZE;
  const padded = Buffer.alloc(paddedLen, 0);
  storeSegs.copy(padded);
  const totalSegs = paddedLen / SEG_SIZE;

  // 1. Initialize
  const initIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey: pda,                       isSigner: false, isWritable: true},
      {pubkey: wallet.publicKey,          isSigner: true,  isWritable: true},
      {pubkey: SystemProgram.programId,   isSigner: false, isWritable: false},
    ],
    data: Buffer.concat([disc('initialize_store'), u64(storeId), str(label), u8(3), u8(0), u8(0)])
  });
  await sendWithRetry(conn, wallet, initIx, `init store ${storeId}`);

  // 2. Write segments in batches
  for (let b = 0; b * BATCH_SEGS < totalSegs; b++) {
    const segOffset = b * BATCH_SEGS;
    const segs = [];
    for (let s = 0; s < BATCH_SEGS && (segOffset + s) < totalSegs; s++) {
      segs.push(padded.slice((segOffset + s) * SEG_SIZE, (segOffset + s + 1) * SEG_SIZE));
    }
    const vecLen = Buffer.allocUnsafe(4); vecLen.writeUInt32LE(segs.length);
    const writeIx = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        {pubkey: pda,                     isSigner: false, isWritable: true},
        {pubkey: wallet.publicKey,        isSigner: true,  isWritable: true},
        {pubkey: SystemProgram.programId, isSigner: false, isWritable: false},
      ],
      data: Buffer.concat([disc('write_segments'), u32(segOffset), vecLen, ...segs, u64(originalLength), u64(0)])
    });
    await sendWithRetry(conn, wallet, writeIx, `write batch ${b+1} store ${storeId}`);
  }

  // 3. Finalize
  const finalIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey: pda,                     isSigner: false, isWritable: true},
      {pubkey: wallet.publicKey,        isSigner: true,  isWritable: false},
      {pubkey: SystemProgram.programId, isSigner: false, isWritable: false},
    ],
    data: disc('finalize_store')
  });
  await sendWithRetry(conn, wallet, finalIx, `finalize store ${storeId}`);

  return pda.toBase58();
}

// ── MAIN ─────────────────────────────────────────────────────
async function main() {
  log('='.repeat(65));
  log(`  PERMA DATA MULTI-STORE UPLOAD`);
  log(`  File: ${path.basename(BIN_FILE)}`);
  log(`  Label: ${BASE_LABEL}`);
  log('='.repeat(65));

  const conn   = new Connection(RPC, {commitment: 'confirmed'});
  const wallet = Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync(WALLET_KEY))));
  const bal    = await conn.getBalance(wallet.publicKey);
  log(`Wallet:  ${wallet.publicKey.toBase58()}`);
  log(`Balance: ${(bal / 1e9).toFixed(4)} XNT`);

  // Detect file format:
  // V3 binary format: [1B flags][8B original_length][32B sha256][N bytes compressed]
  // Plain binary (codec table, etc.): raw bytes, no header
  const binData = fs.readFileSync(BIN_FILE);
  
  // V3 format check: flags byte 0x01-0x03, then original_length that's plausible (<10GB)
  const possibleFlags = binData[0];
  const possibleOrigLen = Number(binData.readBigUInt64LE(1));
  const isV3Format = (possibleFlags >= 1 && possibleFlags <= 3) && 
                     (possibleOrigLen > 0 && possibleOrigLen < 10_000_000_000) &&
                     (binData.length > 41);
  
  let originalLength, sha256hash, compressed;
  if (isV3Format) {
    originalLength = possibleOrigLen;
    sha256hash     = binData.slice(9, 41).toString('hex');
    compressed     = binData.slice(41);
    log(`Format:   V3 encoded binary`);
  } else {
    // Plain binary — upload as-is
    compressed     = binData;
    originalLength = binData.length;
    sha256hash     = crypto.createHash('sha256').update(binData).digest('hex');
    log(`Format:   Plain binary (raw upload)`);
  }

  log(`Original: ${originalLength.toLocaleString()} bytes`);
  log(`Data:     ${compressed.length.toLocaleString()} bytes`);
  log(`SHA256:   ${sha256hash.slice(0,20)}...`);

  // Split into store-sized chunks (MAX_SEGS × SEG_SIZE bytes each)
  const bytesPerStore = MAX_SEGS * SEG_SIZE; // 16,384 bytes
  const totalStores   = Math.ceil(compressed.length / bytesPerStore);
  log(`\nStores needed: ${totalStores} (${bytesPerStore} bytes each)`);

  // Load or create manifest
  let manifest = {
    file: BIN_FILE,
    label: BASE_LABEL,
    original_length: originalLength,
    sha256: sha256hash,
    total_stores: totalStores,
    completed: 0,
    stores: [],
    started_at: new Date().toISOString(),
    finished_at: null,
  };
  if (fs.existsSync(MANIFEST_FILE)) {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE));
    log(`\nResuming from manifest — ${manifest.completed}/${totalStores} stores already done`);
  }

  const startTime = Date.now();

  for (let i = 0; i < totalStores; i++) {
    const existing = manifest.stores.find(s => s.index === i && s.pda);
    if (existing) {
      process.stdout.write(`\r  [${i+1}/${totalStores}] SKIPPED (already on-chain)    `);
      continue;
    }

    const chunkStart = i * bytesPerStore;
    const chunkEnd   = Math.min(chunkStart + bytesPerStore, compressed.length);
    const chunk      = compressed.slice(chunkStart, chunkEnd);
    const storeId    = BigInt(Date.now()) + BigInt(i);
    const label      = `${BASE_LABEL}-${String(i+1).padStart(4,'0')}of${String(totalStores).padStart(4,'0')}`;

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    const pct     = Math.round((i + 1) / totalStores * 100);
    process.stdout.write(`\r  [${i+1}/${totalStores}] ${pct}% — ${elapsed}s elapsed    `);

    try {
      const pda = await writeStore(conn, wallet, storeId, chunk, label, originalLength);
      manifest.stores.push({index: i, store_id: storeId.toString(), pda, bytes: chunk.length, label});
      manifest.completed = manifest.stores.filter(s => s.pda).length;
      fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2));
    } catch (e) {
      log(`\n🚨 FATAL at store ${i+1}/${totalStores}: ${e.message}`);
      log(`Manifest saved — resume with: node scripts/upload_multistore.js`);
      process.exit(1);
    }
  }

  // Final summary
  const totalTime   = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
  const newBal      = await conn.getBalance(wallet.publicKey);
  manifest.finished_at = new Date().toISOString();
  fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2));

  log('\n\n' + '='.repeat(65));
  log(`  ✅ UPLOAD COMPLETE — ${manifest.completed} stores on-chain`);
  log('='.repeat(65));
  log(`  Time:      ${totalTime} minutes`);
  log(`  XNT spent: ${((bal - newBal) / 1e9).toFixed(4)} XNT`);
  log(`  Manifest:  ${MANIFEST_FILE}`);
  log('='.repeat(65));
}

main().catch(e => {
  log(`\nFATAL: ${e.message}`);
  process.exit(1);
});
