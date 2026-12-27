/**
 * test_batch_size.js — Find max safe BATCH_SEGS for write_segments
 * Usage: node scripts/test_batch_size.js <batch_size>
 */
const {Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SystemProgram} = require('@solana/web3.js');
const crypto = require('crypto');
const fs = require('fs');

const RPC        = 'http://127.0.0.1:18899';
const PROGRAM_ID = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const WALLET_KEY = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json';
const TEST_BATCH = parseInt(process.argv[2]) || 50;

function disc(name) { return crypto.createHash('sha256').update('global:' + name).digest().slice(0, 8); }
function u32(n) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n); return b; }
function u64(n) { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function str(s) { const sb = Buffer.from(s, 'utf8'); const lb = Buffer.allocUnsafe(4); lb.writeUInt32LE(sb.length); return Buffer.concat([lb, sb]); }
function u8(n) { return Buffer.from([n]); }

function getStorePDA(owner, storeId) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64LE(BigInt(storeId));
  return PublicKey.findProgramAddressSync([Buffer.from('store'), owner.toBytes(), buf], PROGRAM_ID);
}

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
        try {
          const txInfo = await conn.getTransaction(sig, {commitment: 'confirmed', maxSupportedTransactionVersion: 1});
          if (txInfo?.meta?.logMessages) console.error('Logs:\n  ' + txInfo.meta.logMessages.join('\n  '));
        } catch(_) {}
        throw new Error('TX failed: ' + JSON.stringify(s.value.err));
      }
      if (s.value.confirmationStatus === 'confirmed' || s.value.confirmationStatus === 'finalized') return sig;
    }
  }
  throw new Error('Timeout');
}

async function main() {
  const conn   = new Connection(RPC, {commitment: 'confirmed'});
  const wallet = Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync(WALLET_KEY))));
  const storeId = BigInt(Date.now());
  const [pda]   = getStorePDA(wallet.publicKey, storeId);

  console.log(`Testing BATCH_SEGS=${TEST_BATCH} (${TEST_BATCH*16} bytes/tx)`);

  // Init
  const initIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey:pda, isSigner:false, isWritable:true},
      {pubkey:wallet.publicKey, isSigner:true, isWritable:true},
      {pubkey:SystemProgram.programId, isSigner:false, isWritable:false}
    ],
    data: Buffer.concat([disc('initialize_store'), u64(storeId), str('batch-test'), u8(3), u8(0), u8(0)])
  });
  await sendAndPoll(conn, wallet, initIx);
  console.log('Init OK');

  // Write one batch of TEST_BATCH segments
  const segs = [];
  for (let i = 0; i < TEST_BATCH; i++) segs.push(Buffer.alloc(16, i % 256));
  const vecLen = Buffer.allocUnsafe(4); vecLen.writeUInt32LE(segs.length);
  const writeIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey:pda, isSigner:false, isWritable:true},
      {pubkey:wallet.publicKey, isSigner:true, isWritable:true},
      {pubkey:SystemProgram.programId, isSigner:false, isWritable:false}
    ],
    data: Buffer.concat([disc('write_segments'), u32(0), vecLen, ...segs, u64(1000), u64(0)])
  });
  await sendAndPoll(conn, wallet, writeIx);
  console.log(`✅ BATCH_SEGS=${TEST_BATCH} WORKS — ${TEST_BATCH*16} bytes/tx`);
  console.log(`   At ~2s/tx: 677592 segs / ${TEST_BATCH} = ${Math.ceil(677592/TEST_BATCH)} batches = ~${Math.round(Math.ceil(677592/TEST_BATCH)*2/3600)}h`);
}

main().catch(e => { console.error(`❌ FAILED at BATCH_SEGS=${TEST_BATCH}:`, e.message); process.exit(1); });
