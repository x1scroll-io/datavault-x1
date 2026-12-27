/**
 * test_full_store.js — Write a full 500-segment store to confirm no panic
 */
const {Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SystemProgram} = require('@solana/web3.js');
const crypto = require('crypto');
const fs = require('fs');

const RPC        = 'http://127.0.0.1:18899';
const PROGRAM_ID = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const WALLET_KEY = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json';
const MAX_SEGS   = 500;
const BATCH_SEGS = 40;
const SEG_SIZE   = 16;

function disc(name) { return crypto.createHash('sha256').update('global:' + name).digest().slice(0, 8); }
function u32(n) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n >>> 0); return b; }
function u64(n) { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function str(s) { const sb = Buffer.from(s.slice(0,60), 'utf8'); const lb = Buffer.allocUnsafe(4); lb.writeUInt32LE(sb.length); return Buffer.concat([lb, sb]); }
function u8(n)  { return Buffer.from([n & 0xff]); }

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
  for (let i = 0; i < 90; i++) {
    await new Promise(r => setTimeout(r, 1000));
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

  console.log(`Full store test: ${MAX_SEGS} segments × ${SEG_SIZE} bytes = ${MAX_SEGS * SEG_SIZE} bytes`);
  console.log(`Batches: ${Math.ceil(MAX_SEGS / BATCH_SEGS)} × ${BATCH_SEGS} segs`);

  // Init
  const initIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{pubkey:pda,isSigner:false,isWritable:true},{pubkey:wallet.publicKey,isSigner:true,isWritable:true},{pubkey:SystemProgram.programId,isSigner:false,isWritable:false}],
    data: Buffer.concat([disc('initialize_store'), u64(storeId), str('full-store-test'), u8(3), u8(0), u8(0)])
  });
  await sendAndPoll(conn, wallet, initIx);
  console.log('Init OK');

  // Write all 500 segments in batches of 40
  const allSegs = Buffer.alloc(MAX_SEGS * SEG_SIZE, 0xAB); // fill with test data
  let batchNum = 0;
  for (let offset = 0; offset < MAX_SEGS; offset += BATCH_SEGS) {
    batchNum++;
    const count = Math.min(BATCH_SEGS, MAX_SEGS - offset);
    const segs = [];
    for (let i = 0; i < count; i++) segs.push(allSegs.slice((offset + i) * SEG_SIZE, (offset + i + 1) * SEG_SIZE));
    const vecLen = Buffer.allocUnsafe(4); vecLen.writeUInt32LE(count);
    const writeIx = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [{pubkey:pda,isSigner:false,isWritable:true},{pubkey:wallet.publicKey,isSigner:true,isWritable:true},{pubkey:SystemProgram.programId,isSigner:false,isWritable:false}],
      data: Buffer.concat([disc('write_segments'), u32(offset), vecLen, ...segs, u64(MAX_SEGS * SEG_SIZE), u64(0)])
    });
    await sendAndPoll(conn, wallet, writeIx);
    process.stdout.write(`\r  Batch ${batchNum}/${Math.ceil(MAX_SEGS/BATCH_SEGS)} OK`);
  }

  // Finalize
  const finalIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{pubkey:pda,isSigner:false,isWritable:true},{pubkey:wallet.publicKey,isSigner:true,isWritable:false},{pubkey:SystemProgram.programId,isSigner:false,isWritable:false}],
    data: disc('finalize_store')
  });
  await sendAndPoll(conn, wallet, finalIx);
  console.log(`\n✅ FULL 500-SEGMENT STORE COMPLETE — no panics`);
  console.log(`   PDA: ${pda.toBase58()}`);
}

main().catch(e => { console.error(`\n❌ FAILED:`, e.message); process.exit(1); });
