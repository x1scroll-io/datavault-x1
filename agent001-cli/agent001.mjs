#!/usr/bin/env node
/**
 * agent001 — CLI for Agent 001 Memory Protocol
 *
 * Commands:
 *   agent001 recall              Restore memory from chain → index file
 *   agent001 commit              Commit changed memory to chain (delta)
 *   agent001 commit --full       Force full re-upload (compaction)
 *   agent001 commit --dry-run    Preview changes + cost, no tx
 *   agent001 status              Show chain state + version info
 *   agent001 init                First-time setup wizard
 *
 * Environment:
 *   AGENT001_KEYPAIR_PATH   path to Solana keypair JSON  (required)
 *   AGENT001_INDEX_PATH     path to memory index file    (default: ./AGENT_001_INDEX.md)
 *   AGENT001_ENCODER_PATH   path to encode binary        (auto-detected)
 *   AGENT001_DECODER_PATH   path to decode binary        (auto-detected)
 *   AGENT001_RPC_URL        X1 RPC URL                   (default: https://rpc.mainnet.x1.xyz)
 *   AGENT001_RECALL_MODE    local|chain|chain-clean      (default: local)
 */

import { createHash } from 'crypto';
import { execFileSync, spawnSync } from 'child_process';
import { Connection, PublicKey, Keypair, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname  = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts');

// ── CONFIG FROM ENV ───────────────────────────────────────────────────────────
const KEYPAIR_PATH  = process.env.AGENT001_KEYPAIR_PATH  || '';
const INDEX_PATH    = process.env.AGENT001_INDEX_PATH    || './AGENT_001_INDEX.md';
const ENCODER_PATH  = process.env.AGENT001_ENCODER_PATH  || findBin('encode');
const DECODER_PATH  = process.env.AGENT001_DECODER_PATH  || findBin('decode');
const RPC_URL       = process.env.AGENT001_RPC_URL       || 'https://rpc.mainnet.x1.xyz';
const RECALL_MODE   = process.env.AGENT001_RECALL_MODE   || 'local';
const STATE_DIR     = path.join(os.homedir(), '.agent001');
const SALT          = Buffer.from('agent001-memory-v3');

function findBin(name) {
  const candidates = [
    path.join(STATE_DIR, 'bin', name),
    path.join(__dirname, '..', 'encoder-rs', 'target', 'release', name),
    `/usr/local/bin/permadata-${name}`,
  ];
  return candidates.find(p => fs.existsSync(p)) || name;
}

function requireKeypair() {
  if (!KEYPAIR_PATH) {
    console.error('❌ AGENT001_KEYPAIR_PATH not set');
    console.error('   export AGENT001_KEYPAIR_PATH=/path/to/wallet.json');
    process.exit(1);
  }
  if (!fs.existsSync(KEYPAIR_PATH)) {
    console.error(`❌ Keypair not found: ${KEYPAIR_PATH}`);
    process.exit(1);
  }
  const keyData  = JSON.parse(fs.readFileSync(KEYPAIR_PATH, 'utf8'));
  const keyBytes = Buffer.from(keyData);
  const wallet   = Keypair.fromSecretKey(new Uint8Array(keyData));
  const aesKey   = createHash('sha256').update(keyBytes).update(SALT).digest('hex');
  return { wallet, aesKey, keyData };
}

function loadState() {
  const f = path.join(STATE_DIR, 'delta_chain.json');
  if (!fs.existsSync(f)) return {
    genesis_base_store_id: null, genesis_sha256: null,
    genesis_content_path: null, last_hash: null,
    last_store_id: null, last_version: 0, deltas: [],
  };
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(path.join(STATE_DIR, 'delta_chain.json'), JSON.stringify(state, null, 2));
}

// ── COMMANDS ──────────────────────────────────────────────────────────────────
async function cmdStatus() {
  const state = loadState();
  let walletLine = 'not configured';
  let balance = '?';

  if (KEYPAIR_PATH && fs.existsSync(KEYPAIR_PATH)) {
    const { wallet } = requireKeypair();
    walletLine = wallet.publicKey.toBase58();
    try {
      const conn = new Connection(RPC_URL, 'confirmed');
      const bal  = await conn.getBalance(wallet.publicKey);
      balance    = `${(bal / 1e9).toFixed(4)} XNT`;
    } catch { balance = 'RPC error'; }
  }

  console.log('\n🧠 Agent 001 Status');
  console.log('───────────────────────────────────────');
  console.log(`Wallet:      ${walletLine}`);
  console.log(`Balance:     ${balance}`);
  console.log(`Chain ver:   v${state.last_version}`);
  console.log(`Deltas:      ${state.deltas.length}`);
  console.log(`Last commit: ${state.deltas[state.deltas.length - 1]?.timestamp || 'none'}`);
  console.log(`Last hash:   ${state.last_hash ? state.last_hash.slice(0, 16) + '...' : 'none'}`);
  console.log(`Index:       ${INDEX_PATH} ${fs.existsSync(INDEX_PATH) ? '✅' : '❌ not found'}`);
  console.log(`Recall mode: ${RECALL_MODE}`);
  console.log(`RPC:         ${RPC_URL}`);
  if (state.deltas.length > 0) {
    console.log('\n Recent deltas:');
    state.deltas.slice(-5).forEach(d => {
      console.log(`   v${d.version} | ${d.changes_count} changes | ${d.stores || '?'} store(s) | ${d.timestamp.slice(0, 19)}`);
    });
  }
  console.log('');
}

async function cmdRecall() {
  console.log('🧠 Agent 001 — Recall');
  const { wallet, aesKey } = requireKeypair();
  const localBin = path.join(STATE_DIR, 'chunks', 'brain_index_enc.bin');
  const state = loadState();

  if (!fs.existsSync(localBin) || RECALL_MODE === 'chain' || RECALL_MODE === 'chain-clean') {
    // Delegate to startup_chain_recall.mjs for on-chain fetch
    console.log('   Fetching from chain...');
    const env = { ...process.env, RECALL_MODE };
    const result = spawnSync('node', [path.join(SCRIPTS_DIR, 'startup_chain_recall.mjs')], { stdio: 'inherit', env });
    if (result.status !== 0) { console.error('❌ Recall failed'); process.exit(1); }
    return;
  }

  // Fast path: local bin
  console.log(`   Local bin: ${(fs.statSync(localBin).size / 1024).toFixed(0)} KB`);
  const tmpIn  = path.join(os.tmpdir(), `agent001_recall_${Date.now()}.bin`);
  const tmpOut = tmpIn + '.out';
  fs.copyFileSync(localBin, tmpIn);

  try {
    execFileSync(DECODER_PATH, [tmpIn, '--output', tmpOut, '--decrypt', aesKey], { timeout: 60000 });
    let content = fs.readFileSync(tmpOut, 'utf8');

    // Apply deltas
    const baselinePath = state.genesis_content_path;
    if (baselinePath && fs.existsSync(baselinePath) && state.deltas.length > 0) {
      const latest  = state.deltas[state.deltas.length - 1];
      const latestContent = fs.readFileSync(baselinePath, 'utf8');
      if (createHash('sha256').update(latestContent).digest('hex') === latest.sha256_after) {
        content = latestContent;
        console.log(`   Applied ${state.deltas.length} delta(s) — at v${latest.version}`);
      }
    }

    fs.writeFileSync(INDEX_PATH, content, 'utf8');
    if (RECALL_MODE === 'chain-clean') { fs.unlinkSync(localBin); console.log('   🧹 Local bin freed'); }
    console.log(`\n✅ Recalled → ${INDEX_PATH}`);
    console.log(`   ${content.split('\n').length} lines | ${(content.length / 1024).toFixed(0)} KB`);
  } finally {
    if (fs.existsSync(tmpIn))  fs.unlinkSync(tmpIn);
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  }
}

async function cmdCommit(argv) {
  const dryRun = argv.includes('--dry-run');
  const force  = argv.includes('--force');
  const full   = argv.includes('--full');

  console.log(`🧠 Agent 001 — Commit${dryRun ? ' [DRY RUN]' : ''}${force ? ' [FORCE]' : ''}${full ? ' [FULL]' : ''}`);

  const scriptArgs = [];
  if (dryRun) scriptArgs.push('--dry-run');
  if (force)  scriptArgs.push('--force');
  if (full)   scriptArgs.push('--full');

  // Delegate to commit_delta_to_chain.mjs
  const result = spawnSync('node', [
    path.join(SCRIPTS_DIR, 'commit_delta_to_chain.mjs'),
    ...scriptArgs
  ], { stdio: 'inherit' });

  if (result.status !== 0) { console.error('❌ Commit failed'); process.exit(1); }
}

async function cmdInit() {
  console.log('\n🧠 Agent 001 — First-Time Setup');
  console.log('───────────────────────────────────────');
  console.log('Set these environment variables in your shell profile:');
  console.log('');
  console.log('  export AGENT001_KEYPAIR_PATH=/path/to/your-wallet.json');
  console.log('  export AGENT001_INDEX_PATH=/path/to/AGENT_001_INDEX.md');
  console.log('  export AGENT001_RPC_URL=https://rpc.mainnet.x1.xyz');
  console.log('  export AGENT001_RECALL_MODE=local');
  console.log('');
  console.log('Then run:');
  console.log('  agent001 status    # verify config');
  console.log('  agent001 recall    # restore memory from chain');
  console.log('  agent001 commit    # commit session memory to chain');
  console.log('');
  console.log('Add to session startup (e.g. AGENTS.md):');
  console.log('  agent001 recall');
  console.log('');
  console.log('Add to session end:');
  console.log('  agent001 commit');
  console.log('');
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
const [,, cmd, ...rest] = process.argv;

switch (cmd) {
  case 'recall':  await cmdRecall();       break;
  case 'commit':  await cmdCommit(rest);   break;
  case 'status':  await cmdStatus();       break;
  case 'init':    await cmdInit();         break;
  default:
    console.log('Usage: agent001 <recall|commit|status|init>');
    console.log('       agent001 commit --dry-run');
    console.log('       agent001 commit --full');
    console.log('       agent001 recall  (RECALL_MODE=chain for on-chain fetch)');
    process.exit(0);
}
