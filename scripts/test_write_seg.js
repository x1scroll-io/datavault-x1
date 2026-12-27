/**
 * Test a single write_segments call with full error output
 */
const {Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SystemProgram} = require('@solana/web3.js');
const crypto = require('crypto');
const fs = require('fs');

const RPC = 'http://127.0.0.1:18899';
const PROGRAM_ID = new PublicKey('8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt');
const WALLET_KEY = '/root/.openclaw/workspace/memory/A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK.json';

function disc(name) { return crypto.createHash('sha256').update('global:'+name).digest().slice(0,8); }
function u64(n) { const b=Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function u32(n) { const b=Buffer.allocUnsafe(4); b.writeUInt32LE(n); return b; }
function str(s) { const sb=Buffer.from(s,'utf8'); const lb=Buffer.allocUnsafe(4); lb.writeUInt32LE(sb.length); return Buffer.concat([lb,sb]); }
function u8(n) { return Buffer.from([n]); }

async function sendTx(conn, wallet, ix) {
  const {blockhash} = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({recentBlockhash: blockhash, feePayer: wallet.publicKey}).add(ix);
  tx.sign(wallet);
  const sig = await conn.sendRawTransaction(tx.serialize(), {skipPreflight: false, preflightCommitment: 'confirmed'});
  console.log('Sig:', sig.slice(0,20)+'...');
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const s = await conn.getSignatureStatus(sig);
    if (s && s.value) {
      if (s.value.err) {
        // Get logs
        const tx2 = await conn.getTransaction(sig, {commitment:'confirmed', maxSupportedTransactionVersion:1});
        console.error('TX ERROR:', JSON.stringify(s.value.err));
        if (tx2 && tx2.meta && tx2.meta.logMessages) {
          console.error('LOGS:');
          tx2.meta.logMessages.forEach(l => console.error(' ', l));
        }
        throw new Error('TX failed');
      }
      if (s.value.confirmationStatus === 'confirmed' || s.value.confirmationStatus === 'finalized') {
        console.log('✅ Confirmed in', i+1, 'seconds');
        return sig;
      }
    } else process.stdout.write('.');
  }
  throw new Error('Timeout');
}

async function main() {
  const conn = new Connection(RPC, {commitment: 'confirmed'});
  const wallet = Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync(WALLET_KEY))));
  console.log('Wallet:', wallet.publicKey.toBase58());

  const storeId = BigInt(Date.now());
  const buf = Buffer.allocUnsafe(8); buf.writeBigUInt64LE(storeId);
  const [storePDA] = PublicKey.findProgramAddressSync([Buffer.from('store'), wallet.publicKey.toBytes(), buf], PROGRAM_ID);
  console.log('PDA:', storePDA.toBase58());

  // Init
  console.log('\n1. Initialize store...');
  const initIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey: storePDA, isSigner: false, isWritable: true},
      {pubkey: wallet.publicKey, isSigner: true, isWritable: true},
      {pubkey: SystemProgram.programId, isSigner: false, isWritable: false}
    ],
    data: Buffer.concat([disc('initialize_store'), u64(storeId), str('test'), u8(3), u8(0), u8(0)])
  });
  await sendTx(conn, wallet, initIx);

  // Write 3 segments (48 bytes of data)
  console.log('\n2. Write 3 segments...');
  const segs = [Buffer.alloc(16, 0xAA), Buffer.alloc(16, 0xBB), Buffer.alloc(16, 0xCC)];
  const vecLen = Buffer.allocUnsafe(4); vecLen.writeUInt32LE(3);
  const segData = Buffer.concat([vecLen, ...segs]);
  const writeIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey: storePDA, isSigner: false, isWritable: true},
      {pubkey: wallet.publicKey, isSigner: true, isWritable: true},
      {pubkey: SystemProgram.programId, isSigner: false, isWritable: false}
    ],
    data: Buffer.concat([disc('write_segments'), u32(0), segData, u64(100), u64(12345)])
  });
  await sendTx(conn, wallet, writeIx);

  console.log('\n✅ write_segments works!');
}

main().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
