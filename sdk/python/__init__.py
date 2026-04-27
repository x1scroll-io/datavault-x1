"""
PermaData SDK — Python
Store anything permanently on X1 blockchain.

pip install permadata
"""

from .client import PermaData
from .codec import encode, decode, estimate_cost

__version__ = "0.1.0"
__all__ = ["PermaData", "encode", "decode", "estimate_cost"]
