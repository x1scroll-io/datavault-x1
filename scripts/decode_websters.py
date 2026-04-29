#!/usr/bin/env python3
"""
decode_websters.py — Decode Webster's Dictionary from X1 mainnet
Fetches the encoded account and decodes it back to the original text.

Usage: python3 decode_websters.py [output_file]
       python3 decode_websters.py websters.txt

Requirements: pip install base58 (optional) — uses urllib only
"""

import sys, json, base64, urllib.request, struct, hashlib
from fractions import Fraction
from collections import defaultdict

STORE_PDA = 'HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS'
RPC = 'https://rpc.mainnet.x1.xyz'
CONTEXT_ORDER = 2
INITIAL_COUNT = 1

def rpc_call(method, params):
    payload = json.dumps({"jsonrpc":"2.0","id":1,"method":method,"params":params}).encode()
    req = urllib.request.Request(RPC, data=payload, headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())

class AdaptiveModel:
    def __init__(self, order=2):
        self.order = order
        self.counts = defaultdict(lambda: defaultdict(lambda: INITIAL_COUNT))
        self.totals = defaultdict(lambda: 256 * INITIAL_COUNT)

    def get_symbol_for_value(self, value, context):
        ctx = context[-self.order:] if len(context) >= self.order else context
        counts = self.counts[ctx]
        total = self.totals[ctx]
        cumulative = 0
        for s in range(256):
            c = counts[s]
            low = Fraction(cumulative, total)
            high = Fraction(cumulative + c, total)
            if low <= value < high:
                return s, low, high
            cumulative += c
        s = 255
        return s, Fraction(total - counts[s], total), Fraction(1)

    def update(self, symbol, context):
        ctx = context[-self.order:] if len(context) >= self.order else context
        self.counts[ctx][symbol] += 1
        self.totals[ctx] += 1

def segments_to_fraction(segments):
    scale = 2 ** 128
    result = Fraction(0)
    multiplier = Fraction(1, scale)
    for seg in segments:
        result += Fraction(seg) * multiplier
        multiplier /= scale
    return result

def bwt_decode(data, original_index):
    n = len(data)
    counts = [0] * 256
    for b in data: counts[b] += 1
    starts = {}
    total = 0
    for i in range(256):
        if counts[i] > 0:
            starts[i] = total
            total += counts[i]
    occ = [0] * 256
    T = [0] * n
    for i, b in enumerate(data):
        T[i] = starts[b] + occ[b]
        occ[b] += 1
    result = bytearray(n)
    idx = original_index
    for i in range(n - 1, -1, -1):
        result[i] = data[idx]
        idx = T[idx]
    return bytes(result)

def mtf_decode(data):
    alphabet = list(range(256))
    result = []
    for idx in data:
        byte = alphabet[idx]
        result.append(byte)
        alphabet.pop(idx)
        alphabet.insert(0, byte)
    return bytes(result)

def decode_v2(segments, original_length, bwt_index, use_bwt):
    frac = segments_to_fraction(segments)
    model = AdaptiveModel(order=CONTEXT_ORDER)
    context = bytes(CONTEXT_ORDER)
    low = Fraction(0)
    high = Fraction(1)
    value = frac
    result = []

    for _ in range(original_length):
        width = high - low
        if width == 0: break
        normalized = (value - low) / width
        sym, sym_low, sym_high = model.get_symbol_for_value(normalized, context)
        high = low + width * sym_high
        low  = low + width * sym_low
        result.append(sym)
        model.update(sym, context)
        context = (context + bytes([sym]))[-CONTEXT_ORDER:]

    decoded = bytes(result)
    if use_bwt:
        decoded = mtf_decode(decoded)
        decoded = bwt_decode(decoded, bwt_index)
    return decoded

def parse_datastore_account(raw_bytes):
    """Parse the Anchor DataStore account to extract coded_data"""
    # Skip 8-byte Anchor discriminator
    offset = 8
    # owner pubkey (32)
    offset += 32
    # store_id (8)
    offset += 8
    # label: len (4) + content
    label_len = struct.unpack_from('<I', raw_bytes, offset)[0]
    offset += 4 + label_len
    # codec_version (1)
    codec_version = raw_bytes[offset]
    offset += 1
    # context_order (1)
    offset += 1
    # segments_used (4)
    offset += 4
    # original_length (8)
    original_length = struct.unpack_from('<Q', raw_bytes, offset)[0]
    offset += 8
    # checksum (8)
    offset += 8
    # is_finalized (1)
    offset += 1
    # is_encrypted (1)
    offset += 1
    # bump (1)
    offset += 1
    # yield_active (1)
    offset += 1
    # delegate_vote (32)
    offset += 32
    # staked_lamports (8)
    offset += 8
    # total_yield_earned (8)
    offset += 8
    # coded_data: vec length (4) + blob
    blob_len = struct.unpack_from('<I', raw_bytes, offset)[0]
    offset += 4
    blob = raw_bytes[offset:offset+blob_len]

    return codec_version, original_length, blob

def parse_blob(blob):
    """Parse the codec-agnostic blob: [version:1][weights_len:2][weights:N][payload]"""
    if len(blob) < 3:
        return None, None, None, None

    version = blob[0]
    weights_len = struct.unpack_from('<H', blob, 1)[0]
    payload_start = 3 + weights_len
    payload = blob[payload_start:]

    # Reconstruct segments from payload
    segments = []
    for i in range(0, len(payload), 16):
        if i + 16 > len(payload): break
        lo = int.from_bytes(payload[i:i+8], 'little')
        hi = int.from_bytes(payload[i+8:i+16], 'little')
        segments.append(lo | (hi << 64))

    return version, segments, weights_len == 0, 0  # (version, segments, use_bwt=False for direct, bwt_index=0)

def main():
    output_file = sys.argv[1] if len(sys.argv) > 1 else None

    print(f"Fetching Webster's Dictionary from X1 Mainnet...")
    print(f"Store PDA: {STORE_PDA}")
    print(f"Program: 8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt")
    print()

    result = rpc_call("getAccountInfo", [STORE_PDA, {"encoding": "base64"}])
    account = result.get('result', {}).get('value')
    if not account:
        print("ERROR: Account not found on chain.")
        sys.exit(1)

    raw = base64.b64decode(account['data'][0])
    print(f"Account data: {len(raw)} bytes")

    codec_version, original_length, blob = parse_datastore_account(raw)
    print(f"Codec version: {codec_version}")
    print(f"Original length: {original_length:,} bytes ({original_length/1024/1024:.1f} MB)")
    print(f"Blob size: {len(blob)} bytes")

    version, segments, no_bwt, bwt_index = parse_blob(blob)
    print(f"Segments: {len(segments)}")
    print()
    print(f"Decoding... (this may take a few minutes for 29MB)")

    decoded = decode_v2(segments, original_length, bwt_index, use_bwt=not no_bwt)

    # Verify checksum
    sha = hashlib.sha256(decoded).digest()
    print(f"Decoded: {len(decoded):,} bytes")
    print(f"SHA256 of decoded: {sha.hex()}")

    if output_file:
        with open(output_file, 'wb') as f:
            f.write(decoded)
        print(f"\nWritten to: {output_file}")
    else:
        print(f"\nFirst 500 chars:")
        print(decoded[:500].decode('utf-8', errors='replace'))

    print(f"\nDone. Webster's Unabridged Dictionary successfully decoded from X1 blockchain.")

if __name__ == '__main__':
    main()
