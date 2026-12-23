"""Stem Player: YouTube -> separated stems -> browser mixer."""
import sys
from importlib.metadata import PackageNotFoundError, version

try:
    __version__ = version("prismix")
except PackageNotFoundError:  # running from a bare checkout
    __version__ = "0.0.0"

__version__ = getattr(sys, "prismix_version", __version__)

REPO = "https://github.com/rsx-xxx/prismix"
