/**
 * Agent001 SDK — Permanent AI Memory on X1 Chain
 *
 * Gives any AI agent a persistent, encrypted, on-chain memory
 * that survives restarts, re-deploys, and context resets.
 *
 * Usage:
 *   const mem = new Agent001Memory({ keypairPath: './my-wallet.json' });
 *   await mem.commit();          // save session memory to chain (delta only)
 *   await mem.recall();          // restore memory from chain
 *   const status = mem.status(); // chain state + cost summary
 *
 * Environment variables (alternative to constructor options):
 *   AGENT001_KEYPAIR_PATH   path to Solana keypair JSON
 *   AGENT001_INDEX_PATH     path to memory index file (default: ./AGENT_001_INDEX.md)
 *   AGENT001_ENCODER_PATH   path to permadata Rust encoder binary
 *   AGENT001_RPC_URL        X1 RPC endpoint (default: https://rpc.mainnet.x1.xyz)
 *   AGENT001_RECALL_MODE    local | chain | chain-clean (default: local)
 */

import { Connection, PublicKey, Keypair } from '@solana/web3.js';
import { createHash } from 'crypto';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface Agent001Options {
  keypairPath?: string;
  indexPath?: string;
  encoderPath?: string;
  decoderPath?: string;
  rpcUrl?: string;
  recallMode?: 'local' | 'chain' | 'chain-clean';
  salt?: string;
}

export interface DeltaEntry {
  version: number;
  store_id: string;
  store_id_count: number;
  pdas: string[];
  timestamp: string;
  sha256_after: string;
  changes_count: number;
}

export interface ChainState {
  genesis_base_store_id: string | null;
  genesis_sha256: string | null;
  genesis_content_path: string | null;
  last_hash: string | null;
  last_store_id: string | null;
  last_version: number;
  deltas: DeltaEntry[];
}

export interface CommitResult {
  committed: boolean;
  version?: number;
  changes?: number;
  stores?: number;
  cost_xnt?: number;
  cost_usd?: number;
  pda?: string;
  reason?: string;
}

export interface RecallResult {
  restored: boolean;
  lines: number;
  characters: number;
  deltas_applied: number;
  source: 'local' | 'chain';
}

const PROGRAM_ID = '8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt';
const DEFAULT_RPC = 'https://rpc.mainnet.x1.xyz';
const DEFAULT_SALT = 'agent001-memory-v3';
const CHUNK_BYTES = 7680;

export class Agent001Memory {
  private opts: Required<Agent001Options>;
  private wallet: Keypair;
  private aesKey: string;
  private conn: Connection;
  private stateDir: string;

  constructor(opts: Agent001Options = {}) {
    this.opts = {
      keypairPath:  opts.keypairPath  || process.env.AGENT001_KEYPAIR_PATH  || '',
      indexPath:    opts.indexPath    || process.env.AGENT001_INDEX_PATH    || './AGENT_001_INDEX.md',
      encoderPath:  opts.encoderPath  || process.env.AGENT001_ENCODER_PATH  || this._findBin('encode'),
      decoderPath:  opts.decoderPath  || process.env.AGENT001_DECODER_PATH  || this._findBin('decode'),
      rpcUrl:       opts.rpcUrl       || process.env.AGENT001_RPC_URL       || DEFAULT_RPC,
      recallMode:   (opts.recallMode  || process.env.AGENT001_RECALL_MODE   || 'local') as any,
      salt:         opts.salt         || DEFAULT_SALT,
    };

    if (!this.opts.keypairPath) throw new Error('keypairPath required (or set AGENT001_KEYPAIR_PATH)');
    if (!fs.existsSync(this.opts.keypairPath)) throw new Error(`Keypair not found: ${this.opts.keypairPath}`);

    const keyData  = JSON.parse(fs.readFileSync(this.opts.keypairPath, 'utf8'));
    const keyBytes = Buffer.from(keyData);
    this.wallet    = Keypair.fromSecretKey(new Uint8Array(keyData));
    this.aesKey    = createHash('sha256').update(keyBytes).update(Buffer.from(this.opts.salt)).digest('hex');
    this.conn      = new Connection(this.opts.rpcUrl, 'confirmed');
    this.stateDir  = path.join(os.homedir(), '.agent001');
    fs.mkdirSync(this.stateDir, { recursive: true });
  }

  private _findBin(name: string): string {
    // Look for encoder/decoder in common locations
    const candidates = [
      path.join(process.cwd(), 'encoder-rs', 'target', 'release', name),
      path.join(os.homedir(), '.agent001', 'bin', name),
      `/usr/local/bin/permadata-${name}`,
    ];
    return candidates.find(p => fs.existsSync(p)) || name;
  }

  private _stateFile(name: string): string {
    return path.join(this.stateDir, name);
  }

  private _loadChainState(): ChainState {
    const f = this._stateFile('delta_chain.json');
    if (!fs.existsSync(f)) return {
      genesis_base_store_id: null, genesis_sha256: null,
      genesis_content_path: null, last_hash: null,
      last_store_id: null, last_version: 0, deltas: [],
    };
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  }

  private _saveChainState(state: ChainState): void {
    fs.writeFileSync(this._stateFile('delta_chain.json'), JSON.stringify(state, null, 2));
  }

  private _computeSections(text: string): Map<string, string> {
    const sections = new Map<string, string>();
    const lines = text.split('\n');
    let current = '__preamble__';
    let buf: string[] = [];
    for (const line of lines) {
      if (line.startsWith('## ')) {
        sections.set(current, buf.join('\n'));
        current = line; buf = [line];
      } else { buf.push(line); }
    }
    sections.set(current, buf.join('\n'));
    return sections;
  }

  private _computeDelta(oldContent: string, newContent: string): any[] {
    const oldSec = this._computeSections(oldContent);
    const newSec = this._computeSections(newContent);
    const changes: any[] = [];
    for (const [sec, content] of newSec) {
      if (!oldSec.has(sec)) changes.push({ op: 'add_section', section: sec, content });
      else if (oldSec.get(sec) !== content) changes.push({ op: 'replace_section', section: sec, content });
    }
    for (const sec of oldSec.keys()) {
      if (!newSec.has(sec)) changes.push({ op: 'delete_section', section: sec });
    }
    return changes;
  }

  private _encodeEncrypt(content: string): Buffer {
    const tmpIn  = path.join(os.tmpdir(), `agent001_${Date.now()}.txt`);
    const tmpOut = tmpIn + '.bin';
    fs.writeFileSync(tmpIn, content, 'utf8');
    try {
      const r = spawnSync(this.opts.encoderPath, [tmpIn, '--output', tmpOut, '--encrypt', this.aesKey], { timeout: 120000 });
      if (r.status !== 0) throw new Error(`Encoder failed: ${r.stderr?.toString()}`);
      return fs.readFileSync(tmpOut);
    } finally {
      if (fs.existsSync(tmpIn))  fs.unlinkSync(tmpIn);
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    }
  }

  private _decodeDecrypt(binData: Buffer): string {
    const tmpIn  = path.join(os.tmpdir(), `agent001_${Date.now()}.bin`);
    const tmpOut = tmpIn + '.out';
    fs.writeFileSync(tmpIn, binData);
    try {
      execFileSync(this.opts.decoderPath, [tmpIn, '--output', tmpOut, '--decrypt', this.aesKey], { timeout: 60000 });
      return fs.readFileSync(tmpOut, 'utf8');
    } finally {
      if (fs.existsSync(tmpIn))  fs.unlinkSync(tmpIn);
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    }
  }

  /** Check balance and return XNT amount */
  async balance(): Promise<number> {
    const bal = await this.conn.getBalance(this.wallet.publicKey);
    return bal / 1e9;
  }

  /** Show current chain state summary */
  status(): { wallet: string; version: number; deltas: number; lastHash: string | null; lastCommit: string | null } {
    const state = this._loadChainState();
    const lastDelta = state.deltas[state.deltas.length - 1];
    return {
      wallet:     this.wallet.publicKey.toBase58(),
      version:    state.last_version,
      deltas:     state.deltas.length,
      lastHash:   state.last_hash?.slice(0, 16) + '...' || null,
      lastCommit: lastDelta?.timestamp || null,
    };
  }

  /**
   * Commit current memory index to chain as a delta.
   * Only writes what changed since last commit — ~$0.06/session.
   * Use force=true to commit even if no changes detected.
   * Use full=true to do a complete re-upload (emergency / compaction).
   */
  async commit(opts: { force?: boolean; dryRun?: boolean; full?: boolean } = {}): Promise<CommitResult> {
    if (!fs.existsSync(this.opts.indexPath)) {
      return { committed: false, reason: 'Index file not found' };
    }

    const currentContent = fs.readFileSync(this.opts.indexPath, 'utf8');
    const currentHash    = createHash('sha256').update(currentContent).digest('hex');
    const state          = this._loadChainState();

    if (!opts.force && !opts.full && state.last_hash === currentHash) {
      return { committed: false, reason: 'No changes detected' };
    }

    // First-time setup: save baseline, no delta yet
    const baselinePath = this._stateFile('genesis_content.txt');
    if (!state.genesis_content_path || !fs.existsSync(baselinePath)) {
      fs.writeFileSync(baselinePath, currentContent, 'utf8');
      state.genesis_content_path = baselinePath;
      state.genesis_sha256 = currentHash;
      state.last_hash = currentHash;
      this._saveChainState(state);
      return { committed: false, reason: 'Baseline saved — next session will produce first delta' };
    }

    // Compute delta
    const lastContent = fs.readFileSync(baselinePath, 'utf8');
    const changes     = this._computeDelta(lastContent, currentContent);

    if (!opts.force && changes.length === 0) {
      state.last_hash = currentHash;
      this._saveChainState(state);
      return { committed: false, reason: 'No section changes' };
    }

    const newVersion = state.last_version + 1;
    const deltaPayload = {
      type: 'agent001-delta', version: newVersion,
      prev_store_id: state.last_store_id || state.genesis_base_store_id,
      timestamp: new Date().toISOString(),
      session_date: new Date().toISOString().slice(0, 10),
      changes, full_sha256: currentHash, prev_sha256: state.last_hash,
    };

    if (opts.dryRun) {
      const estStores = Math.ceil(JSON.stringify(deltaPayload).length / CHUNK_BYTES) || 1;
      return {
        committed: false,
        version: newVersion, changes: changes.length, stores: estStores,
        cost_xnt: estStores * 0.0001,
        cost_usd: estStores * 0.0001 * 0.60,
        reason: 'dry-run',
      };
    }

    // Encode + encrypt delta
    const compressed  = this._encodeEncrypt(JSON.stringify(deltaPayload));
    const fileHash    = createHash('sha256').update(compressed).digest();
    const storeId     = fileHash.readBigUInt64LE(0);
    const sha256hex   = compressed.slice(9, 41).toString('hex');
    const origLen     = Number(compressed.readBigUInt64LE(1));
    const chunkCount  = Math.ceil(compressed.length / CHUNK_BYTES);

    // Import write helpers dynamically to keep SDK modular
    const { writeChunksToChain } = await import('./chain_write.js' as any);
    const pdas = await writeChunksToChain(
      this.conn, this.wallet, compressed, storeId,
      `agent001-delta-v${newVersion}`, origLen, sha256hex
    );

    // Update state
    state.last_hash      = currentHash;
    state.last_version   = newVersion;
    state.last_store_id  = storeId.toString();
    state.deltas.push({
      version: newVersion, store_id: storeId.toString(),
      store_id_count: chunkCount, pdas,
      timestamp: new Date().toISOString(),
      sha256_after: currentHash, changes_count: changes.length,
    });
    fs.writeFileSync(baselinePath, currentContent, 'utf8');
    this._saveChainState(state);

    return {
      committed: true, version: newVersion,
      changes: changes.length, stores: chunkCount,
      cost_xnt: chunkCount * 0.0001,
      cost_usd: chunkCount * 0.0001 * 0.60,
      pda: pdas[0],
    };
  }

  /**
   * Recall memory from chain → writes to indexPath.
   * Fast path: uses local bin if present.
   * Set recallMode='chain' to force on-chain fetch.
   */
  async recall(): Promise<RecallResult> {
    const localBin = this._stateFile('chunks/brain_index_enc.bin');
    const state    = this._loadChainState();

    if (fs.existsSync(localBin) && this.opts.recallMode === 'local') {
      const bin     = fs.readFileSync(localBin);
      let content   = this._decodeDecrypt(bin);
      let deltasApplied = 0;

      // Apply deltas on top of genesis content
      const baselinePath = state.genesis_content_path;
      if (baselinePath && fs.existsSync(baselinePath) && state.deltas.length > 0) {
        const latest = state.deltas[state.deltas.length - 1];
        const latestContent = fs.readFileSync(baselinePath, 'utf8');
        if (createHash('sha256').update(latestContent).digest('hex') === latest.sha256_after) {
          content = latestContent;
          deltasApplied = state.deltas.length;
        }
      }

      fs.writeFileSync(this.opts.indexPath, content, 'utf8');
      if (this.opts.recallMode === 'chain-clean') fs.unlinkSync(localBin);

      return { restored: true, lines: content.split('\n').length, characters: content.length, deltas_applied: deltasApplied, source: 'local' };
    }

    // On-chain fetch would go here (disaster recovery)
    // Requires manifest to derive PDAs — see startup_chain_recall.mjs for full implementation
    throw new Error('On-chain recall not yet implemented in SDK — use startup_chain_recall.mjs for now');
  }
}
