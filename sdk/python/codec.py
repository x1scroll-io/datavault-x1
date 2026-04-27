"""
PermaData Codec — Python wrapper around V1/V2/V3 implementations
"""
import sys, os
_client_dir = os.path.join(os.path.dirname(__file__), 
    '../../../../onchain-compress/onchain-compress/client')
sys.path.insert(0, _client_dir)

from codec import encode_for_chain as _encode_v1, decode_from_chain as _decode_v1
from codec_v2 import encode_v2 as _encode_v2, decode_v2 as _decode_v2
from dataclasses import dataclass


def encode(data: bytes, codec: str = 'v2', num_segments: int = None) -> dict:
    """
    Encode bytes for on-chain storage.
    Returns payload dict with segments, checksum, and metadata.
    """
    if codec == 'v1':
        segs = max(64, len(data) // 4) if num_segments is None else num_segments
        return _encode_v1(data, num_segments=segs)
    elif codec == 'v2':
        segs = max(64, min(512, len(data) // 16 + 16)) if num_segments is None else num_segments
        return _encode_v2(data, num_segments=segs)
    elif codec == 'v3':
        try:
            from codec_v3 import encode_v3 as _encode_v3
            return _encode_v3(data, num_segments=num_segments)
        except ImportError:
            raise ImportError("V3 codec requires additional dependencies. Use v2 for now.")
    else:
        raise ValueError(f"Unknown codec: {codec}. Use 'v1', 'v2', or 'v3'.")


def decode(segments: list, original_length: int, checksum: int, codec: str = 'v2') -> bytes:
    """
    Decode segments back to original bytes.
    Verifies checksum.
    """
    payload = {
        'segments': [int(s) for s in segments],
        'original_length': original_length,
        'checksum': checksum,
        'num_segments': len(segments),
        'bwt_index': 0,
        'use_bwt': codec != 'v1',
        'context_order': 2,
    }
    if codec == 'v1':
        return _decode_v1(payload)
    elif codec in ('v2', 'v3'):
        return _decode_v2(payload)
    else:
        raise ValueError(f"Unknown codec: {codec}")


def estimate_cost(bytes_size: int, codec: str = 'v2', xnt_price: float = 0.40) -> 'CostEstimate':
    """Estimate on-chain storage cost without making any transactions."""
    from dataclasses import dataclass

    ratios = {'v1': 2.0, 'v2': 4.0, 'v3': 6.0}
    ratio = ratios.get(codec, 4.0)
    compressed = bytes_size / ratio
    rent_xnt = compressed * 0.00000348
    dev_fee_xnt = 0.000080
    burn_xnt = 0.000020
    total_xnt = rent_xnt + dev_fee_xnt

    class CostEstimate:
        def __init__(self):
            self.original_bytes = bytes_size
            self.compressed_bytes = int(compressed)
            self.compression_ratio = ratio
            self.rent_xnt = rent_xnt
            self.dev_fee_xnt = dev_fee_xnt
            self.burn_xnt = burn_xnt
            self.total_xnt = total_xnt
            self.usd_at_040 = total_xnt * 0.40
            self.usd_at_1   = total_xnt * 1.0
            self.usd_at_10  = total_xnt * 10.0

        def __repr__(self):
            return (f"CostEstimate(original={self.original_bytes:,}B, "
                    f"compressed={self.compressed_bytes:,}B, "
                    f"cost={self.total_xnt:.6f} XNT, "
                    f"usd=${self.usd_at_040:.6f})")

    return CostEstimate()
