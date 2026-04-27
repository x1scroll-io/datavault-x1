/**
 * DataVault X1 — Arithmetic Codec TypeScript Client
 * Encodes any data into a rational number stored on X1 on-chain accounts
 * No IPFS. No Arweave. Pure on-chain.
 *
 * Author: x1scroll.io
 */

import { Connection, PublicKey, Transaction, SystemProgram, Keypair, sendAndConfirmTransaction } from "@solana/web3.js";
import { createHash } from "crypto";

// ── CONFIG ─────────────────────────────────────────────────────
export const X1_RPC = "https://rpc.mainnet.x1.xyz";
export const PROGRAM_ID = new PublicKey("8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt");
export const DEV_WALLET = new PublicKey("FrnkhDmv6KkDYHrhi25TzRPmNP7LLPUD8XqSdk9Vc2zm");
export const BURN_ADDRESS = new PublicKey("1nc1nerator11111111111111111111111111111111");

// Dev surcharge: 10x base gas (~0.000050 XNT)
export const DEV_SURCHARGE_LAMPORTS = 50000n;
// 5% of dev surcharge burned
export const BURN_LAMPORTS = (DEV_SURCHARGE_LAMPORTS * 5n) / 100n;
// Dev keeps 95%
export const DEV_LAMPORTS = DEV_SURCHARGE_LAMPORTS - BURN_LAMPORTS;

const PRECISION_BITS = 128n;
const SCALE = 2n ** PRECISION_BITS;

// ── TYPES ──────────────────────────────────────────────────────
export interface ProbTable {
  symbols: number[];
  numerators: number[];
  total: number;
}

export interface EncodedPayload {
  originalLength: number;
  checksum: bigint;
  alphabetSize: number;
  symbols: number[];
  numerators: number[];
  segments: bigint[];
  numSegments: number;
}

export interface StoreMetadata {
  storeId: bigint;
  label: string;
  owner: PublicKey;
  originalLength: number;
  checksum: bigint;
  isFinalized: boolean;
}

// ── PROBABILITY TABLE ──────────────────────────────────────────
function buildProbTable(data: Uint8Array): ProbTable {
  const counts = new Map<number, number>();
  for (const byte of data) {
    counts.set(byte, (counts.get(byte) ?? 0) + 1);
  }
  const symbols = Array.from(counts.keys()).sort((a, b) => a - b);
  const numerators = symbols.map(s => counts.get(s)!);
  const total = numerators.reduce((a, b) => a + b, 0);
  return { symbols, numerators, total };
}

// ── ARITHMETIC ENCODER ─────────────────────────────────────────
// We use BigInt rational arithmetic for precision
// Fraction represented as { num: bigint, den: bigint }
type Frac = { num: bigint; den: bigint };

function frac(num: bigint, den: bigint): Frac {
  return { num, den };
}

function fracAdd(a: Frac, b: Frac): Frac {
  return frac(a.num * b.den + b.num * a.den, a.den * b.den);
}

function fracMul(a: Frac, b: Frac): Frac {
  return frac(a.num * b.num, a.den * b.den);
}

function fracSub(a: Frac, b: Frac): Frac {
  return frac(a.num * b.den - b.num * a.den, a.den * b.den);
}

export function encode(data: Uint8Array): EncodedPayload {
  if (data.length === 0) throw new Error("Cannot encode empty data");

  const probTable = buildProbTable(data);
  const { symbols, numerators, total } = probTable;

  // Build cumulative ranges
  const ranges = new Map<number, { low: Frac; high: Frac }>();
  let cumulative = frac(0n, 1n);
  for (let i = 0; i < symbols.length; i++) {
    const sym = symbols[i];
    const freq = frac(BigInt(numerators[i]), BigInt(total));
    const high = fracAdd(cumulative, freq);
    ranges.set(sym, { low: cumulative, high });
    cumulative = high;
  }

  // Arithmetic encode
  let low = frac(0n, 1n);
  let high = frac(1n, 1n);

  for (const byte of data) {
    const { low: symLow, high: symHigh } = ranges.get(byte)!;
    const width = fracSub(high, low);
    const newHigh = fracAdd(low, fracMul(width, symHigh));
    const newLow = fracAdd(low, fracMul(width, symLow));
    high = newHigh;
    low = newLow;
  }

  // Midpoint
  const mid = fracAdd(low, fracMul(fracSub(high, low), frac(1n, 2n)));

  // Pack into segments
  const numSegments = Math.ceil(data.length * 2 / 16) + 4; // heuristic
  const segments = fractionToSegments(mid, numSegments);

  const checksum = computeChecksum(data);

  return {
    originalLength: data.length,
    checksum,
    alphabetSize: symbols.length,
    symbols,
    numerators,
    segments,
    numSegments,
  };
}

// ── FRACTION → U128 SEGMENTS ───────────────────────────────────
function fractionToSegments(frac: Frac, count: number): bigint[] {
  const segments: bigint[] = [];
  let num = frac.num;
  let den = frac.den;

  for (let i = 0; i < count; i++) {
    const scaled = num * SCALE;
    const segment = scaled / den;
    segments.push(segment);
    num = scaled - segment * den; // remainder
  }
  return segments;
}

function segmentsToFraction(segments: bigint[]): Frac {
  let num = 0n;
  let den = 1n;
  let multiplier_den = SCALE;

  for (const seg of segments) {
    // result += seg / (SCALE^(i+1))
    num = num * multiplier_den + seg * den;
    den = den * multiplier_den;
    multiplier_den = SCALE;
  }
  return { num, den };
}

// ── DECODER ────────────────────────────────────────────────────
export function decode(payload: EncodedPayload): Uint8Array {
  const { segments, symbols, numerators, originalLength } = payload;
  const total = numerators.reduce((a, b) => a + b, 0);

  // Rebuild ranges
  const ranges = new Map<number, { low: Frac; high: Frac }>();
  let cumulative = frac(0n, 1n);
  for (let i = 0; i < symbols.length; i++) {
    const sym = symbols[i];
    const freq = frac(BigInt(numerators[i]), BigInt(total));
    const high = fracAdd(cumulative, freq);
    ranges.set(sym, { low: cumulative, high });
    cumulative = high;
  }

  const value = segmentsToFraction(segments);
  const result: number[] = [];
  let low = frac(0n, 1n);
  let high = frac(1n, 1n);

  for (let i = 0; i < originalLength; i++) {
    const width = fracSub(high, low);
    const normalized_num = (value.num * low.den - low.num * value.den);
    const normalized_den = width.num * value.den;

    for (const sym of symbols) {
      const { low: symLow, high: symHigh } = ranges.get(sym)!;
      // Check: symLow <= normalized < symHigh
      const cmpLow = symLow.num * normalized_den - normalized_num * symLow.den;
      const cmpHigh = symHigh.num * normalized_den - normalized_num * symHigh.den;
      if (cmpLow <= 0n && cmpHigh > 0n) {
        result.push(sym);
        const newHigh = fracAdd(low, fracMul(width, symHigh));
        const newLow = fracAdd(low, fracMul(width, symLow));
        high = newHigh;
        low = newLow;
        break;
      }
    }
  }

  return new Uint8Array(result);
}

// ── CHECKSUM ───────────────────────────────────────────────────
function computeChecksum(data: Uint8Array): bigint {
  const hash = createHash("sha256").update(data).digest();
  return BigInt("0x" + hash.slice(0, 8).toString("hex"));
}

// ── HIGH-LEVEL API ─────────────────────────────────────────────
export function encodeFile(data: Uint8Array, numSegments?: number): EncodedPayload {
  console.log(`[encode] Input: ${data.length} bytes`);
  const payload = encode(data);
  console.log(`[encode] Alphabet: ${payload.alphabetSize} symbols`);
  console.log(`[encode] Segments: ${payload.numSegments} x u128`);

  // Verify round-trip
  const recovered = decode(payload);
  let match = recovered.length === data.length;
  if (match) {
    for (let i = 0; i < data.length; i++) {
      if (recovered[i] !== data[i]) { match = false; break; }
    }
  }
  if (!match) throw new Error("Encoding round-trip verification FAILED");
  console.log(`[encode] ✅ Round-trip verified`);

  return payload;
}

export function decodeFile(payload: EncodedPayload): Uint8Array {
  const data = decode(payload);
  const cs = computeChecksum(data);
  if (cs !== payload.checksum) {
    throw new Error(`Checksum mismatch: expected ${payload.checksum}, got ${cs}`);
  }
  return data;
}

// ── CONNECTION HELPERS ─────────────────────────────────────────
export function getConnection(): Connection {
  return new Connection(X1_RPC, "confirmed");
}

export function getStorePDA(owner: PublicKey, storeId: bigint): [PublicKey, number] {
  const storeIdBuf = Buffer.allocUnsafe(8);
  storeIdBuf.writeBigUInt64LE(storeId);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("store"), owner.toBytes(), storeIdBuf],
    PROGRAM_ID
  );
}

// ── COST ESTIMATOR ─────────────────────────────────────────────
export function estimateCost(dataBytes: number): {
  compressedBytes: number;
  segmentsNeeded: number;
  accountsNeeded: number;
  rentXNT: number;
  devFeeXNT: number;
  totalXNT: number;
} {
  const compressionRatio = 4;
  const compressedBytes = Math.ceil(dataBytes / compressionRatio);
  const segmentsNeeded = Math.ceil(compressedBytes / 16);
  const accountsNeeded = Math.ceil(compressedBytes / (10 * 1024 * 1024));
  const rentXNT = compressedBytes * 0.00000348;
  const devFeeXNT = 0.000050; // per write tx
  const totalXNT = rentXNT + devFeeXNT;

  return { compressedBytes, segmentsNeeded, accountsNeeded, rentXNT, devFeeXNT, totalXNT };
}
