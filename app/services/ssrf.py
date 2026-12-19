import asyncio
import ipaddress
import socket
from urllib.parse import urlparse


class SSRFBlockedError(ValueError):
    """Raised when a target URL violates outbound SSRF policy."""


_IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address


def _unwrap_ip(ip: _IPAddress) -> _IPAddress:
    """Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1) to IPv4."""
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    return ip


def _is_ip_allowed(raw_ip: _IPAddress, *, allow_local: bool) -> tuple[bool, str | None]:
    ip = _unwrap_ip(raw_ip)

    if ip.is_link_local:
        return False, "link-local/metadata IP blocked"
    if ip.is_multicast:
        return False, "multicast IP blocked"
    if ip.is_unspecified:
        return False, "unspecified IP blocked"
    if ip.is_loopback:
        if allow_local:
            return True, None
        return False, "loopback IP blocked"
    if ip.is_private:
        return False, "private IP blocked"
    if ip.is_reserved:
        return False, "reserved IP blocked"
    return True, None


async def validate_target_url(target_url: str, *, allow_local: bool = False) -> str:
    """Validate URL scheme and resolved IPs against SSRF rules (non-blocking DNS)."""
    cleaned = target_url.strip()
    if any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        raise SSRFBlockedError("target_url must not contain whitespace or control characters.")

    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise SSRFBlockedError("target_url must use http or https with a valid hostname.")

    hostname = parsed.hostname
    port = parsed.port or (443 if parsed.scheme == "https" else 80)

    # Check IP literals directly without invoking DNS.
    try:
        literal_ip = ipaddress.ip_address(hostname)
    except ValueError:
        literal_ip = None

    if literal_ip is not None:
        allowed, reason = _is_ip_allowed(literal_ip, allow_local=allow_local)
        if not allowed:
            raise SSRFBlockedError(f"Blocked destination IP ({reason}).")
        return cleaned

    # Non-blocking DNS resolution via event loop executor.
    try:
        addr_infos = await asyncio.get_running_loop().getaddrinfo(
            hostname,
            port,
            type=socket.SOCK_STREAM,
        )
    except (socket.gaierror, OSError) as exc:
        raise SSRFBlockedError(f"Failed to resolve target host ({type(exc).__name__}).") from exc

    if not addr_infos:
        raise SSRFBlockedError("Target host resolved to no addresses.")

    for info in addr_infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        try:
            resolved_ip = ipaddress.ip_address(sockaddr[0])
        except ValueError as exc:
            raise SSRFBlockedError("Target host resolved to an invalid IP address.") from exc
        allowed, reason = _is_ip_allowed(resolved_ip, allow_local=allow_local)
        if not allowed:
            raise SSRFBlockedError(f"Blocked destination IP ({reason}).")

    return cleaned
