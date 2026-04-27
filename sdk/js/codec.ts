/**
 * PermaData Codec — JavaScript implementation of V2 adaptive arithmetic coding
 * Runs in browser (via WebAssembly) and Node.js
 */

import { createHash } from 'crypto';
import type { CostEstimate } from './types';

// Constants
const CONTEXT_ORDER = 2;
const INITIAL_COUNT = 1n;
const PRECISION = 128n;
const SCALE = 2n ** PRECISION;

// ── PROBABILITY MODEL ──────────────────────────────────────────

class AdaptiveModel {
  private counts: Map<number, BigUint64Array> = new Map();
  private totals: Map<number, bigint> = new Map();

  private ctxKey(ctx: Uint8Array): number {
    if (ctx.length >= 2) return (ctx[ctx.length-2] << 8) | ctx[ctx.length-1];
    if (ctx.length === 1) return ctx[0];
    return 0;
  }

  getRange(symbol: number, context: Uint8Array): [bigint, bigint] {
    const key = this.ctxKey(context);
    const counts = this.counts.get(key);
    const total = this.totals.get(key) ?? BigInt(256) * INITIAL_COUNT;

    let cumLow = 0n;
    let cumHigh = INITIAL_COUNT;

    if (counts) {
      let cum = 0n;
      for (let s = 0; s <= 255; s++) {
        const c = counts[s] ?? INITIAL_COUNT;
        if (s === symbol) { cumLow = cum; cumHigh = cum + c; break; }
        cum += c;
      }
    } else {
      cumLow = BigInt(symbol) * INITIAL_COUNT;
      cumHigh = cumLow + INITIAL_COUNT;
    }

    return [cumLow * 1n / total, cumHigh * 1n / total]; // simplified
  }

  getRangePrecise(symbol: number, context: Uint8Array): [bigint, bigint, bigint] {
    const key = this.ctxKey(context);
    const counts = this.counts.get(key);
    const total = this.totals.get(key) ?? BigInt(256) * INITIAL_COUNT;

    let cum = 0n;
    for (let s = 0; s <= 255; s++) {
      const c = counts ? (counts[s] ?? INITIAL_COUNT) : INITIAL_COUNT;
      if (s === symbol) {
        return [cum, cum + c, total];
      }
      cum += c;
    }
    return [0n, INITIAL_COUNT, total];
  }

  findSymbol(value: bigint, total: bigint, context: Uint8Array): [number, bigint, bigint, bigint] {
    const key = this.ctxKey(context);
    const counts = this.counts.get(key);
    const tot = this.totals.get(key) ?? BigInt(256) * INITIAL_COUNT;

    let cum = 0n;
    for (let s = 0; s <= 255; s++) {
      const c = counts ? (counts[s] ?? INITIAL_COUNT) : INITIAL_COUNT;
      if (value * tot >= cum * total && value * tot < (cum + c) * total) {
        return [s, cum, cum + c, tot];
      }
      cum += c;
      if (s === 255) return [s, cum - c, cum, tot];
    }
    return [255, 0n, tot, tot];
  }

  update(symbol: number, context: Uint8Array): void {
    const key = this.ctxKey(context);
    if (!this.counts.has(key)) {
      const arr = new BigUint64Array(256).fill(INITIAL_COUNT);
      this.counts.set(key, arr);
      this.totals.set(key, BigInt(256) * INITIAL_COUNT);
    }
    this.counts.get(key)![symbol]++;
    this.totals.set(key, (this.totals.get(key) ?? 0n) + 1n);
  }
}

// ── SEGMENT PACKING ────────────────────────────────────────────

export function fractionToSegments(num: bigint, den: bigint, count: number): bigint[] {
  const segments: bigint[] = [];
  let n = num, d = den;

  if (d === 0n) return new Array(count).fill(0n);

  for (let i = 0; i < count; i++) {
    let seg = 0n;
    for (let bit = 127n; bit >= 0n; bit--) {
      n *= 2n;
      if (n >= d) { seg |= (1n << bit); n -= d; }
    }
    segments.push(seg);
    if (n === 0n) { while (segments.length < count) segments.push(0n); break; }
  }

  while (segments.length < count) segments.push(0n);
  return segments;
}

export function segmentsToFraction(segments: bigint[]): [bigint, bigint] {
  if (!segments.length) return [0n, 1n];
  // Use first segment as approximation: f ≈ seg[0] / 2^128
  return [segments[0], (1n << 128n) - 1n];
}

// ── ENCODE ─────────────────────────────────────────────────────

export function encode(data: Uint8Array): { segments: bigint[]; checksum: bigint; numSegments: number } {
  if (!data.length) throw new Error('Empty data');

  const model = new AdaptiveModel();
  let low = [0n, 1n]; // [num, den]
  let high = [1n, 1n];
  const ctx = new Uint8Array(CONTEXT_ORDER);

  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    const [symLow, symHigh, total] = model.getRangePrecise(byte, ctx);
    const [ln, ld] = low;
    const [hn, hd] = high;

    // width = high - low
    const widthN = hn * ld - ln * hd;
    const widthD = ld * hd;

    // new_high = low + width * sym_high/total
    const nhN = ln * widthD * total + widthN * hd * symHigh;
    const nhD = ld * widthD * total;
    // new_low = low + width * sym_low/total
    const nlN = ln * widthD * total + widthN * hd * symLow;
    const nlD = nhD;

    // Simplify to prevent bigint explosion
    const g1 = gcd(nhN, nhD); high = [nhN/g1, nhD/g1];
    const g2 = gcd(nlN, nlD); low  = [nlN/g2, nlD/g2];

    model.update(byte, ctx);
    ctx.copyWithin(0, 1);
    ctx[CONTEXT_ORDER - 1] = byte;
  }

  // Midpoint
  const midN = low[0] * high[1] + high[0] * low[1];
  const midD = low[1] * high[1] * 2n;
  const g = gcd(midN, midD);

  const numSegments = Math.min(512, Math.max(64, Math.ceil(data.length / 16) + 16));
  const segments = fractionToSegments(midN/g, midD/g, numSegments);

  const hash = createHash('sha256').update(data).digest();
  const checksum = BigInt('0x' + hash.slice(0,8).toString('hex'));

  return { segments, checksum, numSegments };
}

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) { [a, b] = [b, a % b]; }
  return a || 1n;
}

// ── COST ESTIMATOR ─────────────────────────────────────────────

export function estimateCost(bytes: number, codec: 'v1'|'v2'|'v3' = 'v2'): CostEstimate {
  const ratios: Record<string, number> = { v1: 2, v2: 4, v3: 6 };
  const ratio = ratios[codec];
  const compressed = bytes / ratio;
  const rentXNT = compressed * 0.00000348;
  const devFeeXNT = 0.000080;
  const burnXNT = 0.000020;
  const totalXNT = rentXNT + devFeeXNT;

  return {
    originalBytes: bytes,
    compressedBytes: Math.ceil(compressed),
    compressionRatio: ratio,
    rentXNT,
    devFeeXNT,
    burnXNT,
    totalXNT,
    usdAt040: totalXNT * 0.40,
    usdAt1: totalXNT * 1.0,
    usdAt10: totalXNT * 10.0,
  };
}
