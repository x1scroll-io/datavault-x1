"""
PermaData Python Client
"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../../../../onchain-compress/onchain-compress/client'))

from .codec import encode, decode, estimate_cost
from dataclasses import dataclass
from typing import Optional
import json


PROGRAM_ID  = "8ksW5j9oudqk2s47QcPjj5s5p7aT5ebrAzVMUYuqXQgt"
TREASURY    = "A1TRS3i2g62Zf6K4vybsW4JLx8wifqSoThyTQqXNaLDK"
INCINERATOR = "1nc1nerator11111111111111111111111111111111"
X1_RPC      = "https://rpc.mainnet.x1.xyz"

NETWORKS = {
    "x1-mainnet":      "https://rpc.mainnet.x1.xyz",
    "x1-devnet":       "https://devnet.x1.xyz",
    "solana-mainnet":  "https://api.mainnet-beta.solana.com",
}


@dataclass
class StoreResult:
    pda: str
    init_tx: str
    write_txs: list
    finalize_tx: str
    original_bytes: int
    compressed_bytes: int
    compression_ratio: float
    cost_xnt: float
    cost_usd: float
    checksum: int
    codec: str
    store_id: int


@dataclass
class CostEstimate:
    original_bytes: int
    compressed_bytes: int
    compression_ratio: float
    rent_xnt: float
    dev_fee_xnt: float
    burn_xnt: float
    total_xnt: float
    usd_at_040: float
    usd_at_1: float
    usd_at_10: float


class PermaData:
    """
    PermaData client for storing data permanently on X1 blockchain.

    Example:
        from solders.keypair import Keypair
        from permadata import PermaData

        wallet = Keypair.from_json(open('wallet.json').read())
        client = PermaData(wallet=wallet, network='x1-mainnet')

        result = client.store(b'Hello, permanent world!', label='my-first-store')
        print(f'Stored at: {result.pda}')
        print(f'Cost: {result.cost_xnt:.6f} XNT')
    """

    def __init__(self, wallet=None, network: str = 'x1-mainnet', api_key: str = None):
        self.wallet = wallet
        self.rpc_url = NETWORKS.get(network, network)
        self.api_key = api_key

    def store(self, data: bytes, label: str = None, codec: str = 'v2',
              store_id: int = None) -> StoreResult:
        """
        Store data permanently on X1 blockchain.

        Args:
            data: Raw bytes to store (any file type)
            label: Human-readable label (max 64 chars)
            codec: 'v1' | 'v2' (default) | 'v3'
            store_id: Optional custom store ID (auto-generated if None)

        Returns:
            StoreResult with permanent PDA address and transaction details
        """
        import time
        if store_id is None:
            store_id = int(time.time() * 1000)
        if label is None:
            label = f'permadata-{store_id}'

        payload = encode(data, codec=codec)
        est = estimate_cost(len(data), codec=codec)

        # Build and send transactions via Solana CLI or solders
        # Full implementation requires solders package
        # This is the interface — wire to solders for production use
        raise NotImplementedError(
            "Install solders: pip install permadata[solana]\n"
            "Or use the JavaScript SDK for full on-chain integration."
        )

    def estimate(self, bytes_size: int, codec: str = 'v2') -> CostEstimate:
        """
        Estimate cost before storing — no transaction needed.

        Args:
            bytes_size: Size of data in bytes
            codec: 'v1' | 'v2' | 'v3'

        Returns:
            CostEstimate with XNT and USD costs
        """
        return estimate_cost(bytes_size, codec=codec)

    def retrieve(self, pda: str) -> bytes:
        """
        Retrieve data from a permanent on-chain address.

        Args:
            pda: The store PDA address returned by store()

        Returns:
            Original bytes, verified by checksum
        """
        import urllib.request
        payload = json.dumps({
            "jsonrpc": "2.0", "id": 1,
            "method": "getAccountInfo",
            "params": [pda, {"encoding": "base64"}]
        }).encode()
        req = urllib.request.Request(
            self.rpc_url, data=payload,
            headers={"Content-Type": "application/json"}
        )
        with urllib.request.urlopen(req, timeout=30) as r:
            result = json.loads(r.read())

        account = result.get("result", {}).get("value")
        if not account:
            raise ValueError(f"No account found at {pda}")

        import base64
        raw = base64.b64decode(account["data"][0])
        return self._decode_account(raw)

    def _decode_account(self, raw: bytes) -> bytes:
        """Parse DataStore account and decode the compressed data."""
        # Skip discriminator (8 bytes)
        offset = 8
        # owner (32) + store_id (8)
        offset += 40
        # label: len (4) + content
        label_len = int.from_bytes(raw[offset:offset+4], 'little')
        offset += 4 + label_len
        # codec_version (1) + context_order (1) + segments_used (4) +
        # original_length (8) + checksum (8) + is_finalized (1) + bump (1)
        codec_version = raw[offset]
        offset += 1 + 1 + 4
        original_length = int.from_bytes(raw[offset:offset+8], 'little')
        offset += 8
        checksum = int.from_bytes(raw[offset:offset+8], 'little')
        offset += 8 + 1 + 1
        # coded_data vec: len (4) + blob
        blob_len = int.from_bytes(raw[offset:offset+4], 'little')
        offset += 4
        blob = raw[offset:offset+blob_len]

        # Parse blob header
        weights_len = int.from_bytes(blob[1:3], 'little')
        payload = blob[3 + weights_len:]

        # Reconstruct segments
        segments = []
        for i in range(0, len(payload), 16):
            if i + 16 > len(payload): break
            lo = int.from_bytes(payload[i:i+8], 'little')
            hi = int.from_bytes(payload[i+8:i+16], 'little')
            segments.append(lo | (hi << 64))

        return decode(segments, original_length, checksum, codec=f'v{codec_version}')
