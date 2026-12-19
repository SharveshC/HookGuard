import hashlib
import hmac
import secrets
import string
from collections.abc import Mapping

SIGNATURE_HEADER = "X-HookGuard-Signature"
_HEX_DIGITS = frozenset(string.hexdigits)
_SENSITIVE_HEADERS = frozenset(
    {
        "authorization",
        "proxy-authorization",
        "cookie",
        "set-cookie",
        "x-hookguard-signature",
        "x-api-key",
    }
)


def generate_signing_secret() -> str:
    """Generate a 256-bit CSPRNG hex signing secret."""
    return secrets.token_hex(32)


def verify_hmac_signature(
    raw_body: bytes,
    signing_secret: str,
    signature_header: str | None,
) -> bool:
    """Verify `X-HookGuard-Signature: sha256=<hex>` in constant time."""
    if not signature_header:
        return False

    prefix, sep, provided_hex = signature_header.strip().partition("=")
    if sep != "=" or prefix != "sha256" or len(provided_hex) != 64:
        return False
    if not all(ch in _HEX_DIGITS for ch in provided_hex):
        return False

    expected_hex = hmac.new(
        signing_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected_hex, provided_hex.lower())


def sanitize_headers(headers: Mapping[str, str]) -> dict[str, str]:
    """Return a lowercase copy of request headers with sensitive entries removed."""
    return {
        key.lower(): value
        for key, value in headers.items()
        if key.lower() not in _SENSITIVE_HEADERS
    }
