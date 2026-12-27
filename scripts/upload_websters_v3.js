/**
 * upload_websters_v3.js — Write Webster's Dictionary (V3 encoded) to X1 Mainnet
 * Zero fees version — treasury/burn accounts removed from program.
 * Uses poll-based confirmation (no WS dependency).
 * 
 * Usage: node upload_websters_v3.js
 */

const {Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SystemProgram} = require('@solana/web3.js');
const crypto = require('crypto');
const fs = require('fs');

// ── CONFIG ────────────────────────────────────────────────────
const RPC          = 'http://127.0.0.1:18899'; // SSH tunnel → validator local RPC
const PROGRAM_ID   = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const WALLET_KEY   = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json';
const BIN_FILE     = '/root/.openclaw/workspace/projects/datavault-x1/websters_dictionary.txt.encoded.bin';

// Segment size matches on-chain program (u128 = 16 bytes)
const SEG_SIZE     = 16;
const BATCH_SEGS   = 40;  // 40 segments × 16 bytes = 640 bytes per tx (tested max safe value)

// ── HELPERS ──────────────────────────────────────────────────
function disc(name) { return crypto.createHash('sha256').update('global:' + name).digest().slice(0, 8); }
function u8(n)  { return Buffer.from([n]); }
function u32(n) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n); return b; }
function u64(n) { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function str(s) { const sb = Buffer.from(s, 'utf8'); const lb = Buffer.allocUnsafe(4); lb.writeUInt32LE(sb.length); return Buffer.concat([lb, sb]); }

function getStorePDA(owner, storeId) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64LE(BigInt(storeId));
  return PublicKey.findProgramAddressSync([Buffer.from('store'), owner.toBytes(), buf], PROGRAM_ID);
}

// Poll-based tx confirmation — no WebSocket required
async function sendAndPoll(conn, wallet, ix) {
  const {blockhash} = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({recentBlockhash: blockhash, feePayer: wallet.publicKey}).add(ix);
  tx.sign(wallet);
  const sig = await conn.sendRawTransaction(tx.serialize(), {skipPreflight: false, preflightCommitment: 'confirmed'});
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 800));
    const s = await conn.getSignatureStatus(sig);
    if (s && s.value) {
      if (s.value.err) {
        // Try to get logs
        try {
          const txInfo = await conn.getTransaction(sig, {commitment: 'confirmed', maxSupportedTransactionVersion: 1});
          if (txInfo && txInfo.meta && txInfo.meta.logMessages) {
            console.error('\n  Logs:', txInfo.meta.logMessages.join('\n    '));
          }
        } catch(_) {}
        throw new Error('TX failed: ' + JSON.stringify(s.value.err));
      }
      if (s.value.confirmationStatus === 'confirmed' || s.value.confirmationStatus === 'finalized') {
        return sig;
      }
    }
  }
  throw new Error('Confirmation timeout for ' + sig);
}

// ── MAIN ─────────────────────────────────────────────────────
async function main() {
  console.log('='.repeat(65));
  console.log("  WEBSTER'S DICTIONARY — V3 ON-CHAIN UPLOAD");
  console.log('  DataVault X1 | x1scroll.io | Zero Fees');
  console.log('='.repeat(65));

  const conn   = new Connection(RPC, {commitment: 'confirmed'});
  const wallet = Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync(WALLET_KEY))));
  const bal    = await conn.getBalance(wallet.publicKey);
  console.log(`\nWallet:  ${wallet.publicKey.toBase58()}`);
  console.log(`Balance: ${(bal / 1e9).toFixed(4)} XNT`);

  // Parse V3 binary: [1B flags][8B original_length][32B sha256][N bytes compressed]
  const binData        = fs.readFileSync(BIN_FILE);
  const flags          = binData[0];
  const originalLength = binData.readBigUInt64LE(1);
  const sha256hash     = binData.slice(9, 41).toString('hex');
  const compressed     = binData.slice(41);

  console.log(`\nFile:     ${BIN_FILE}`);
  console.log(`Original: ${originalLength.toLocaleString()} bytes`);
  console.log(`Encoded:  ${compressed.length.toLocaleString()} bytes`);
  console.log(`Ratio:    ${(Number(originalLength) / compressed.length).toFixed(2)}x`);
  console.log(`SHA256:   ${sha256hash.slice(0, 20)}...`);

  // Pad compressed data to segment boundary
  const paddedLen  = Math.ceil(compressed.length / SEG_SIZE) * SEG_SIZE;
  const padded     = Buffer.alloc(paddedLen);
  compressed.copy(padded);
  const totalSegs  = paddedLen / SEG_SIZE;
  const totalBatch = Math.ceil(totalSegs / BATCH_SEGS);

  console.log(`\nSegments: ${totalSegs} × 16 bytes`);
  console.log(`Batches:  ${totalBatch} × ${BATCH_SEGS} segments`);

  const storeId   = BigInt(Date.now());
  const [storePDA] = getStorePDA(wallet.publicKey, storeId);
  console.log(`\nStore ID: ${storeId}`);
  console.log(`PDA:      ${storePDA.toBase58()}`);

  // ── 1. Initialize store ──────────────────────────────────
  console.log('\n[1/3] Initializing store...');
  const initIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey: storePDA,                  isSigner: false, isWritable: true},
      {pubkey: wallet.publicKey,          isSigner: true,  isWritable: true},
      {pubkey: SystemProgram.programId,   isSigner: false, isWritable: false},
    ],
    data: Buffer.concat([disc('initialize_store'), u64(storeId), str("Webster's Unabridged Dictionary"), u8(3), u8(0), u8(0)])
  });
  const initSig = await sendAndPoll(conn, wallet, initIx);
  console.log(`  ✅ ${initSig.slice(0, 20)}...`);

  // ── 2. Write segments in batches ─────────────────────────
  console.log(`\n[2/3] Writing ${totalBatch} batches...`);
  const startTime = Date.now();

  for (let b = 0; b < totalBatch; b++) {
    const segOffset = b * BATCH_SEGS;
    const segSlice  = [];
    for (let s = 0; s < BATCH_SEGS && (segOffset + s) < totalSegs; s++) {
      segSlice.push(padded.slice((segOffset + s) * SEG_SIZE, (segOffset + s + 1) * SEG_SIZE));
    }

    const vecLen = Buffer.allocUnsafe(4); vecLen.writeUInt32LE(segSlice.length);
    const segData = Buffer.concat([vecLen, ...segSlice]);

    const writeIx = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        {pubkey: storePDA,                isSigner: false, isWritable: true},
        {pubkey: wallet.publicKey,        isSigner: true,  isWritable: true},
        {pubkey: SystemProgram.programId, isSigner: false, isWritable: false},
      ],
      data: Buffer.concat([disc('write_segments'), u32(segOffset), segData, u64(originalLength), u64(0)])
    });

    const sig = await sendAndPoll(conn, wallet, writeIx);
    const pct = Math.round((b + 1) / totalBatch * 100);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    process.stdout.write(`\r  [${b+1}/${totalBatch}] ${pct}% — ${elapsed}s elapsed    `);
  }

  console.log('\n  ✅ All segments written');

  // ── 3. Finalize ──────────────────────────────────────────
  console.log('\n[3/3] Finalizing (immutable)...');
  const finalIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey: storePDA,                isSigner: false, isWritable: true},
      {pubkey: wallet.publicKey,        isSigner: true,  isWritable: false},
      {pubkey: SystemProgram.programId, isSigner: false, isWritable: false},
    ],
    data: disc('finalize_store')
  });
  const finSig = await sendAndPoll(conn, wallet, finalIx);
  console.log(`  ✅ ${finSig.slice(0, 20)}...`);

  const totalTime = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
  const newBal    = await conn.getBalance(wallet.publicKey);

  console.log('\n' + '='.repeat(65));
  console.log("  WEBSTER'S DICTIONARY IS NOW ON-CHAIN FOREVER ✅");
  console.log('='.repeat(65));
  console.log(`  PDA:       ${storePDA.toBase58()}`);
  console.log(`  Program:   ${PROGRAM_ID.toBase58()}`);
  console.log(`  Time:      ${totalTime} minutes`);
  console.log(`  XNT spent: ${((bal - newBal) / 1e9).toFixed(4)} XNT`);
  console.log('='.repeat(65));

  // Save manifest
  const manifest = {store_pda: storePDA.toBase58(), store_id: storeId.toString(), original_length: originalLength.toString(), sha256: sha256hash, codec: 'v3', timestamp: new Date().toISOString()};
  fs.writeFileSync(BIN_FILE + '.manifest.json', JSON.stringify(manifest, null, 2));
  console.log(`\nManifest: ${BIN_FILE}.manifest.json`);
}

main().catch(e => { console.error('\nFATAL:', e.message); process.exit(1); });
