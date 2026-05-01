#!/usr/bin/env python3
"""
PermaData — Retrieve any stored data from X1 blockchain
Uses the Rust V3 decoder for maximum speed.

Usage:
    python3 retrieve.py                          # decode Webster's Dictionary (default)
    python3 retrieve.py <PDA>                    # decode any PermaData store
    python3 retrieve.py <PDA> --out file.txt     # save to file instead of stdout
    python3 retrieve.py <PDA> --preview          # show first 2000 chars only
    python3 retrieve.py <PDA> --pure-python      # fallback: no Rust binary needed
    python3 retrieve.py <PDA> --stream            # print to terminal live as it decodes (Ctrl+C to stop)

Example:
    python3 retrieve.py HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS

Program ID: 8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt
Network:    X1 Mainnet (rpc.mainnet.x1.xyz)
"""

import sys, json, base64, urllib.request, struct, hashlib, time, os, tempfile, subprocess, shutil
from pathlib import Path
from collections import defaultdict
from fractions import Fraction

# ── CONFIG ────────────────────────────────────────────────────────────────────
DEFAULT_PDA   = 'HKeZ7UoNV4C2ZMdchRaN2NocB73AJYyMdtac5r4NrdSS'
RPC_URL       = 'https://rpc.mainnet.x1.xyz'
PROGRAM_ID    = '8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt'
CONTEXT_ORDER = 2
INITIAL_COUNT = 1

# Rust binary — look relative to this script, then in PATH
SCRIPT_DIR  = Path(__file__).parent.resolve()
RUST_DECODE = (SCRIPT_DIR / '../onchain-compress/onchain-compress/encoder-rs/target/release/decode').resolve()
if not RUST_DECODE.exists():
    RUST_DECODE = shutil.which('permadata-decode') or None

# ── COLORS ────────────────────────────────────────────────────────────────────
C = {'reset':'\x1b[0m','bold':'\x1b[1m','cyan':'\x1b[36m','green':'\x1b[32m',
     'yellow':'\x1b[33m','dim':'\x1b[2m','red':'\x1b[31m','blue':'\x1b[34m'}
def c(col, txt): return C.get(col,'') + txt + C['reset']

# ── RPC ───────────────────────────────────────────────────────────────────────
def rpc(method, params):
    payload = json.dumps({"jsonrpc":"2.0","id":1,"method":method,"params":params}).encode()
    req = urllib.request.Request(RPC_URL, data=payload, headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())

# ── PARSE DATASTORE ACCOUNT ───────────────────────────────────────────────────
def parse_datastore(raw):
    off = 8 + 32 + 8
    label_len = struct.unpack_from('<I', raw, off)[0]; off += 4 + label_len
    codec_version = raw[off]; off += 1
    off += 1 + 4
    original_length = struct.unpack_from('<Q', raw, off)[0]; off += 8
    off += 8 + 1 + 1 + 4 + 8 + 1 + 1 + 32 + 8 + 8
    blob_len = struct.unpack_from('<I', raw, off)[0]; off += 4
    blob = raw[off:off+blob_len]
    return codec_version, original_length, blob

def parse_blob(blob):
    # On-chain format for Webster's V2: Vec<u128> = [u32 count][16 bytes each]
    # This was written by write_websters.ts using encodeU128Vec()
    # Format: [4 bytes: segment count LE][16 bytes × N: each u128 as lo(8)+hi(8) LE]
    seg_count = struct.unpack_from('<I', blob, 0)[0]
    segments = []
    off = 4
    for i in range(seg_count):
        if off + 16 > len(blob): break
        lo = int.from_bytes(blob[off:off+8],   'little')
        hi = int.from_bytes(blob[off+8:off+16], 'little')
        segments.append(lo | (hi << 64))
        off += 16
    use_bwt = False  # Webster's V2 was stored without BWT
    return segments, use_bwt

# ── BUILD RUST-COMPATIBLE ENCODED FILE ────────────────────────────────────────
def build_encoded_file(segments, original_length, use_bwt, original_sha256):
    """
    Reconstruct the file format the Rust decoder expects:
    [1 byte flags][8 bytes original_length][32 bytes sha256][N bytes payload]
    payload = 16 bytes per segment (lo:8 + hi:8, little-endian)
    """
    flags = 0  # not encrypted
    header = bytes([flags]) + original_length.to_bytes(8, 'little') + original_sha256
    payload = bytearray()
    for seg in segments:
        lo = seg & ((1 << 64) - 1)
        hi = seg >> 64
        payload += lo.to_bytes(8, 'little')
        payload += hi.to_bytes(8, 'little')
    return header + bytes(payload)

# ── PURE PYTHON FALLBACK DECODER ──────────────────────────────────────────────
class AdaptiveModel:
    def __init__(self, order=2):
        self.order  = order
        self.counts = defaultdict(lambda: defaultdict(lambda: INITIAL_COUNT))
        self.totals = defaultdict(lambda: 256 * INITIAL_COUNT)

    def get_symbol(self, value, context):
        ctx = bytes(context[-self.order:])
        counts, total = self.counts[ctx], self.totals[ctx]
        cum = 0
        for s in range(256):
            c = counts[s]
            lo, hi = Fraction(cum, total), Fraction(cum+c, total)
            if lo <= value < hi: return s, lo, hi
            cum += c
        return 255, Fraction(total-counts[255], total), Fraction(1)

    def update(self, sym, context):
        ctx = bytes(context[-self.order:])
        self.counts[ctx][sym] += 1
        self.totals[ctx] += 1

def segments_to_fraction(segs):
    scale = 2**128
    result, mult = Fraction(0), Fraction(1, scale)
    for s in segs:
        result += Fraction(s) * mult; mult /= scale
    return result

def decode_python_stream(segments, length, outfile):
    """Stream mode — print decoded text to terminal as it decodes. Ctrl+C to stop."""
    value   = segments_to_fraction(segments)
    model   = AdaptiveModel(CONTEXT_ORDER)
    context = [0] * CONTEXT_ORDER
    low, high = Fraction(0), Fraction(1)
    t_start = time.time()
    buf = bytearray()
    FIRST_FLUSH  = 10000  # first burst: 10k chars to hook them fast
    FLUSH_EVERY  = 512    # then stream every 512 bytes
    first_flushed = False
    f = open(outfile, 'w', encoding='utf-8', errors='replace') if outfile else None

    sys.stderr.write('\n')
    try:
        for i in range(length):
            width = high - low
            if width == 0: break
            norm  = (value - low) / width
            sym, slo, shi = model.get_symbol(norm, context)
            high = low + width * shi
            low  = low + width * slo
            buf.append(sym)
            model.update(sym, context)
            context.append(sym)
            if len(context) > CONTEXT_ORDER: context.pop(0)

            # First flush: dump 10k chars immediately — hook them before they lose interest
            # Then keep streaming every 512 bytes
            should_flush = (
                (not first_flushed and len(buf) >= FIRST_FLUSH) or
                (first_flushed and len(buf) >= FLUSH_EVERY)
            )
            if should_flush:
                chunk = buf.decode('utf-8', errors='replace')
                if not first_flushed:
                    sys.stderr.write('\n')
                    sys.stderr.flush()
                    first_flushed = True
                sys.stdout.write(chunk)
                sys.stdout.flush()
                if f: f.write(chunk)
                buf.clear()
                if i % 5000 == 0 and i > 0:
                    elapsed = time.time() - t_start
                    eta = (elapsed / i) * (length - i)
                    sys.stderr.write(f'\r  [{i:,}/{length:,} decoded | {elapsed:.0f}s | ETA {eta:.0f}s | Ctrl+C to stop]  ')
                    sys.stderr.flush()

    except KeyboardInterrupt:
        # Flush remainder
        if buf:
            chunk = buf.decode('utf-8', errors='replace')
            sys.stdout.write(chunk)
            if f: f.write(chunk)
        if f: f.close()
        sys.stderr.write('\n\n  ⚠️  Stopped by user. Partial output saved.\n')
        return bytes()

    # Flush remainder
    if buf:
        chunk = buf.decode('utf-8', errors='replace')
        sys.stdout.write(chunk)
        if f: f.write(chunk)
    if f: f.close()
    sys.stderr.write('\n')
    return bytes()  # already printed, no need to return


def decode_python(segments, length, use_bwt):
    value   = segments_to_fraction(segments)
    model   = AdaptiveModel(CONTEXT_ORDER)
    context = [0] * CONTEXT_ORDER
    low, high = Fraction(0), Fraction(1)
    result  = bytearray()
    t_start = time.time()
    bar_w   = 40

    for i in range(length):
        if i % 500 == 0:
            pct     = int(i / length * 100)
            filled  = int(bar_w * pct / 100)
            elapsed = time.time() - t_start
            eta     = (elapsed / max(i,1)) * (length - i)
            sys.stderr.write(f'\r  [{"█"*filled}{"░"*(bar_w-filled)}] {pct:3d}%  ETA {eta:.0f}s  ')
            sys.stderr.flush()

        width = high - low
        if width == 0: break
        norm  = (value - low) / width
        sym, slo, shi = model.get_symbol(norm, context)
        high = low + width * shi
        low  = low + width * slo
        result.append(sym)
        model.update(sym, context)
        context.append(sym)
        if len(context) > CONTEXT_ORDER: context.pop(0)

    sys.stderr.write(f'\r  [{"█"*bar_w}] 100%  Done!{" "*30}\n')
    sys.stderr.flush()

    decoded = bytes(result)
    if use_bwt:
        # MTF decode
        alphabet = list(range(256)); out = bytearray()
        for idx in decoded:
            b = alphabet[idx]; out.append(b); alphabet.pop(idx); alphabet.insert(0, b)
        decoded = bytes(out)
        # BWT decode
        n = len(decoded); counts = [0]*256
        for b in decoded: counts[b] += 1
        starts = {}; total = 0
        for i in range(256):
            if counts[i]: starts[i] = total; total += counts[i]
        occ = [0]*256; T = [0]*n
        for i, b in enumerate(decoded): T[i] = starts[b] + occ[b]; occ[b] += 1
        result2 = bytearray(n); idx = 0
        for i in range(n-1, -1, -1): result2[i] = decoded[idx]; idx = T[idx]
        decoded = bytes(result2)
    return decoded

# ── MAIN ──────────────────────────────────────────────────────────────────────
def main():
    args        = sys.argv[1:]
    pda         = DEFAULT_PDA
    outfile     = None
    preview     = False
    pure_python = False
    stream_mode = False

    i = 0
    while i < len(args):
        if args[i] == '--out' and i+1 < len(args):
            outfile = args[i+1]; i += 2
        elif args[i] == '--preview':
            preview = True; i += 1
        elif args[i] == '--pure-python':
            pure_python = True; i += 1
        elif args[i] == '--stream':
            stream_mode = True; i += 1
        elif not args[i].startswith('--'):
            pda = args[i]; i += 1
        else:
            i += 1

    use_rust = RUST_DECODE and not pure_python

    print()
    print(c('bold', '  PermaData — X1 Blockchain Retrieval'))
    print(c('dim',  '  ' + '─'*52))
    print(f"  {c('cyan','PDA:')}      {pda}")
    print(f"  {c('cyan','Program:')}  {PROGRAM_ID}")
    print(f"  {c('cyan','Network:')}  X1 Mainnet")
    print(f"  {c('cyan','Decoder:')}  {'Rust (fast)' if use_rust else 'Python (pure, slower)'}")
    print()

    # Fetch
    print(f"  {c('yellow','→')} Fetching from X1 mainnet...")
    t0     = time.time()
    result = rpc('getAccountInfo', [pda, {"encoding": "base64"}])
    acct   = result.get('result', {}).get('value')
    if not acct:
        print(f"  {c('red','✗')} Account not found: {pda}"); sys.exit(1)

    raw = base64.b64decode(acct['data'][0])
    print(f"  {c('green','✓')} Fetched: {len(raw):,} bytes  ({time.time()-t0:.1f}s)")

    codec_version, original_length, blob = parse_datastore(raw)
    segments, use_bwt = parse_blob(blob)

    ratio = original_length / max(len(blob), 1)
    print(f"  {c('green','✓')} Codec V{codec_version} | {original_length:,} bytes ({original_length/1048576:.1f} MB) | {ratio:.0f}x compression")
    print()

    if preview:
        original_length = min(original_length, 2000)
        print(f"  {c('yellow','→')} Preview mode — first {original_length} bytes\n")

    # Stream mode — print to terminal as it decodes, Ctrl+C to stop
    if stream_mode:
        save_path = outfile or 'permadata_decoded.txt'
        print(f"  {c('yellow','→')} STREAM MODE — dictionary printing to terminal now...")
        print(f"  {c('dim','  Ctrl+C to stop | Also saving to: ' + save_path)}")
        print(c('bold', '  ' + '═'*52))
        print()
        decode_python_stream(segments, original_length, save_path)
        print()
        print(c('bold', '  ' + '═'*52))
        print(f"  {c('green','✓')} Saved to: {save_path}")
        return

    t1 = time.time()

    if use_rust and not preview:
        print(f"  {c('yellow','→')} Decoding with Rust binary...")

        # Write encoded file to temp
        # Use a zero sha256 — Rust decoder will still decode, just won't verify
        encoded = build_encoded_file(segments, original_length, use_bwt, b'\x00'*32)
        with tempfile.NamedTemporaryFile(suffix='.bin', delete=False) as tmp:
            tmp.write(encoded); tmp_path = tmp.name

        try:
            out_path = outfile if outfile else tmp_path + '.out'
            result = subprocess.run(
                [str(RUST_DECODE), tmp_path, '--output', out_path],
                capture_output=False, text=True
            )
            elapsed = time.time() - t1

            if result.returncode != 0:
                print(f"  {c('yellow','⚠')}  Rust decode failed — falling back to Python")
                use_rust = False
            else:
                with open(out_path, 'rb') as f:
                    decoded = f.read()
                if out_path != outfile:
                    os.unlink(out_path)
        finally:
            os.unlink(tmp_path)

    if not use_rust or preview:
        print(f"  {c('yellow','→')} Decoding {original_length:,} bytes...")
        if not preview:
            print(f"  {c('dim','  (~30-90s for large files — use --pure-python flag if Rust binary missing)')}")
        print()
        decoded = decode_python(segments, original_length, use_bwt and not preview)
        elapsed = time.time() - t1

    sha256  = hashlib.sha256(decoded).hexdigest()
    text    = decoded.decode('utf-8', errors='replace')
    elapsed_total = time.time() - t0

    print(f"  {c('green','✓')} Decoded: {len(decoded):,} bytes in {elapsed:.1f}s")
    print(f"  {c('green','✓')} SHA-256: {sha256[:32]}...")
    print()

    # Auto-save to file if no --out given (avoids terminal swallowing 28MB)
    auto_saved = False
    if not outfile:
        outfile = 'permadata_decoded.txt'
        auto_saved = True

    with open(outfile, 'w', encoding='utf-8') as f: f.write(text)
    print(f"  {c('green','✓')} Saved: {c('bold', outfile)}  ({len(text):,} chars)")
    if auto_saved:
        print(f"  {c('cyan','→')} Open it:")
        # Windows WSL
        if os.path.exists('/mnt/c'):
            win_path = outfile if os.path.isabs(outfile) else os.path.join(os.getcwd(), outfile)
            win_path = win_path.replace('/mnt/c/', 'C:\\')
            print(f"     explorer.exe {outfile}   (Windows)")
        print(f"     cat {outfile} | less   (Linux/Mac)")
        print(f"     head -100 {outfile}    (preview first 100 lines)")

    print()
    print(c('bold',  '  ' + '═'*52))
    print(f"  {c('green','✓ COMPLETE.')}  {len(decoded):,} bytes | {elapsed_total:.1f}s total")
    print(f"  {c('dim','  Permanent. Verifiable. On X1 blockchain.')}")
    print(c('bold',  '  ' + '═'*52))
    print()

if __name__ == '__main__':
    main()
