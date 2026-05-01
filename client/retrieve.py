#!/usr/bin/env python3
"""
PermaData — Retrieve any stored data from X1 blockchain
One command. No dependencies. Just Python stdlib + X1 RPC.

Usage:
    python3 retrieve.py                          # decode Webster's Dictionary (default)
    python3 retrieve.py <PDA>                    # decode any PermaData store
    python3 retrieve.py <PDA> --out file.txt     # save to file instead of stdout
    python3 retrieve.py <PDA> --preview          # show first 2000 chars only

Example:
    python3 retrieve.py HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS

Program ID: 8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt
Network:    X1 Mainnet (rpc.mainnet.x1.xyz)
"""

import sys, json, base64, urllib.request, struct, hashlib, time
from fractions import Fraction
from collections import defaultdict

# ── CONFIG ────────────────────────────────────────────────────────────────────
DEFAULT_PDA    = 'HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS'
RPC_URL        = 'https://rpc.mainnet.x1.xyz'
CONTEXT_ORDER  = 2
INITIAL_COUNT  = 1
PROGRAM_ID     = '8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt'

# ── COLORS ────────────────────────────────────────────────────────────────────
C = {
    'reset':  '\x1b[0m',
    'bold':   '\x1b[1m',
    'cyan':   '\x1b[36m',
    'green':  '\x1b[32m',
    'yellow': '\x1b[33m',
    'dim':    '\x1b[2m',
    'red':    '\x1b[31m',
}
def c(color, text): return C.get(color,'') + text + C['reset']

# ── RPC ───────────────────────────────────────────────────────────────────────
def rpc(method, params):
    payload = json.dumps({"jsonrpc":"2.0","id":1,"method":method,"params":params}).encode()
    req = urllib.request.Request(RPC_URL, data=payload, headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())

# ── PARSE DATASTORE ───────────────────────────────────────────────────────────
def parse_datastore(raw):
    off = 8 + 32 + 8  # disc + owner + store_id
    label_len = struct.unpack_from('<I', raw, off)[0]; off += 4 + label_len
    codec_version = raw[off]; off += 1
    off += 1  # context_order
    off += 4  # segments_used
    original_length = struct.unpack_from('<Q', raw, off)[0]; off += 8
    off += 8  # checksum
    off += 1 + 1  # finalized + encrypted
    off += 4 + 8 + 1  # version + prev_store_id + bump
    off += 1 + 32 + 8 + 8  # yield_active + delegate_vote + staked + earned
    blob_len = struct.unpack_from('<I', raw, off)[0]; off += 4
    blob = raw[off:off+blob_len]
    return codec_version, original_length, blob

# ── PARSE BLOB ────────────────────────────────────────────────────────────────
def parse_blob(blob):
    version    = blob[0]
    weights_len = struct.unpack_from('<H', blob, 1)[0]
    payload    = blob[3 + weights_len:]
    segments   = []
    for i in range(0, len(payload) - 15, 16):
        lo = int.from_bytes(payload[i:i+8],   'little')
        hi = int.from_bytes(payload[i+8:i+16], 'little')
        segments.append(lo | (hi << 64))
    use_bwt = weights_len > 0
    return version, segments, use_bwt

# ── ADAPTIVE MODEL ────────────────────────────────────────────────────────────
class AdaptiveModel:
    def __init__(self, order=2):
        self.order  = order
        self.counts = defaultdict(lambda: defaultdict(lambda: INITIAL_COUNT))
        self.totals = defaultdict(lambda: 256 * INITIAL_COUNT)

    def get_symbol(self, value, context):
        ctx    = bytes(context[-self.order:])
        counts = self.counts[ctx]
        total  = self.totals[ctx]
        cum    = 0
        for s in range(256):
            c = counts[s]
            lo = Fraction(cum,   total)
            hi = Fraction(cum+c, total)
            if lo <= value < hi:
                return s, lo, hi
            cum += c
        return 255, Fraction(total-counts[255], total), Fraction(1)

    def update(self, sym, context):
        ctx = bytes(context[-self.order:])
        self.counts[ctx][sym] += 1
        self.totals[ctx]      += 1

# ── DECODE ────────────────────────────────────────────────────────────────────
def segments_to_fraction(segs):
    scale = 2**128
    result, mult = Fraction(0), Fraction(1, scale)
    for s in segs:
        result += Fraction(s) * mult
        mult   /= scale
    return result

def decode_v2(segments, length, use_bwt):
    value   = segments_to_fraction(segments)
    model   = AdaptiveModel(CONTEXT_ORDER)
    context = [0] * CONTEXT_ORDER
    low, high = Fraction(0), Fraction(1)
    result  = bytearray()

    bar_width = 40
    last_pct  = -1
    t_start   = time.time()

    for i in range(length):
        pct = int(i / length * 100)
        if pct != last_pct and pct % 2 == 0:
            filled  = int(bar_width * pct / 100)
            elapsed = time.time() - t_start
            eta     = (elapsed / max(i,1)) * (length - i)
            bar     = '█' * filled + '░' * (bar_width - filled)
            sys.stderr.write(f'\r  [{bar}] {pct:3d}%  {i:,}/{length:,}  ETA {eta:.0f}s  ')
            sys.stderr.flush()
            last_pct = pct

        width = high - low
        if width == 0: break
        norm  = (value - low) / width
        sym, sym_lo, sym_hi = model.get_symbol(norm, context)
        high  = low + width * sym_hi
        low   = low + width * sym_lo
        result.append(sym)
        model.update(sym, context)
        context.append(sym)
        if len(context) > CONTEXT_ORDER: context.pop(0)

    sys.stderr.write(f'\r  [{"█"*bar_width}] 100%  Done!{" "*30}\n')
    sys.stderr.flush()

    decoded = bytes(result)
    if use_bwt:
        decoded = mtf_decode(decoded)
        decoded = bwt_decode(decoded, 0)
    return decoded

def mtf_decode(data):
    alphabet = list(range(256))
    result   = bytearray()
    for idx in data:
        b = alphabet[idx]
        result.append(b)
        alphabet.pop(idx)
        alphabet.insert(0, b)
    return bytes(result)

def bwt_decode(data, original_index):
    n      = len(data)
    counts = [0] * 256
    for b in data: counts[b] += 1
    starts = {}
    total  = 0
    for i in range(256):
        if counts[i]: starts[i] = total; total += counts[i]
    occ = [0] * 256
    T   = [0] * n
    for i, b in enumerate(data):
        T[i] = starts[b] + occ[b]; occ[b] += 1
    result = bytearray(n)
    idx    = original_index
    for i in range(n-1, -1, -1):
        result[i] = data[idx]; idx = T[idx]
    return bytes(result)

# ── MAIN ──────────────────────────────────────────────────────────────────────
def main():
    args    = sys.argv[1:]
    pda     = DEFAULT_PDA
    outfile = None
    preview = False

    i = 0
    while i < len(args):
        if args[i] == '--out' and i+1 < len(args):
            outfile = args[i+1]; i += 2
        elif args[i] == '--preview':
            preview = True; i += 1
        elif not args[i].startswith('--'):
            pda = args[i]; i += 1
        else:
            i += 1

    print()
    print(c('bold', '  PermaData — X1 Blockchain Retrieval'))
    print(c('dim',  '  ' + '─'*50))
    print(f"  {c('cyan','PDA:')}     {pda}")
    print(f"  {c('cyan','Program:')} {PROGRAM_ID}")
    print(f"  {c('cyan','Network:')} X1 Mainnet")
    print()

    # Fetch account
    print(f"  {c('yellow','→')} Fetching account from chain...")
    result  = rpc('getAccountInfo', [pda, {"encoding": "base64"}])
    account = result.get('result', {}).get('value')
    if not account:
        print(f"  {c('red','✗')} Account not found: {pda}")
        sys.exit(1)

    raw = base64.b64decode(account['data'][0])
    print(f"  {c('green','✓')} Account: {len(raw):,} bytes on-chain")

    # Parse
    codec_version, original_length, blob = parse_datastore(raw)
    version, segments, use_bwt = parse_blob(blob)

    print(f"  {c('green','✓')} Codec: V{codec_version} | Original: {original_length:,} bytes ({original_length/1024/1024:.1f} MB)")
    print(f"  {c('green','✓')} Compressed blob: {len(blob):,} bytes | Segments: {len(segments)} | BWT: {use_bwt}")
    print()

    if preview:
        original_length = min(original_length, 2000)
        print(f"  {c('yellow','→')} Preview mode — decoding first {original_length:,} bytes")
    else:
        print(f"  {c('yellow','→')} Decoding {original_length:,} bytes...")
        print(f"  {c('dim','  (this takes ~30-60 seconds for large files)')}")
    print()

    t0 = time.time()
    decoded = decode_v2(segments, original_length, use_bwt and not preview)
    elapsed = time.time() - t0

    # Verify
    sha256 = hashlib.sha256(decoded).hexdigest()
    print(f"  {c('green','✓')} Decoded: {len(decoded):,} bytes in {elapsed:.1f}s")
    print(f"  {c('green','✓')} SHA-256: {sha256[:32]}...")
    print()

    text = decoded.decode('utf-8', errors='replace')

    if outfile:
        with open(outfile, 'w', encoding='utf-8') as f:
            f.write(text)
        print(f"  {c('green','✓')} Written to: {c('bold', outfile)}")
        print(f"  {c('dim','  ' + str(len(text)) + ' characters saved')}")
    else:
        # Print to stdout — let it rip
        print(c('bold', '  ' + '═'*50))
        print(c('cyan', '  DECODED OUTPUT:'))
        print(c('bold', '  ' + '═'*50))
        print()
        sys.stdout.write(text)
        sys.stdout.flush()

    print()
    print(c('bold', '  ' + '═'*50))
    print(f"  {c('green','✓ DONE.')} {len(text):,} characters decoded from X1 blockchain.")
    print(f"  {c('dim','  Permanent. Verifiable. Yours.')}")
    print(c('bold', '  ' + '═'*50))
    print()

if __name__ == '__main__':
    main()
