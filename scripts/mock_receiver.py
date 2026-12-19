"""Minimal stdlib local webhook receiver for testing HookGuard Module 3.

Example usage:
    python scripts/mock_receiver.py --mode 200 --secret <endpoint_signing_secret>
    python scripts/mock_receiver.py --mode 500
    python scripts/mock_receiver.py --mode 400
"""

import argparse
import hashlib
import hmac
import json
from http.server import BaseHTTPRequestHandler, HTTPServer


def make_handler(mode: int, secret: str | None) -> type[BaseHTTPRequestHandler]:
    class ReceiverHandler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            content_length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(content_length)

            sig_header = self.headers.get("X-HookGuard-Signature")
            hmac_status = "UNCHECKED"
            if secret is not None:
                expected = "sha256=" + hmac.new(
                    secret.encode("utf-8"),
                    raw_body,
                    hashlib.sha256,
                ).hexdigest()
                if sig_header and hmac.compare_digest(expected, sig_header.strip().lower()):
                    hmac_status = "MATCH"
                else:
                    hmac_status = "MISMATCH"

            print(
                f"[mock_receiver] path={self.path} mode={mode} "
                f"event_id={self.headers.get('X-HookGuard-Event-Id')} "
                f"attempt={self.headers.get('X-HookGuard-Attempt')} "
                f"idem={self.headers.get('X-HookGuard-Idempotency-Key')} "
                f"hmac={hmac_status} body={raw_body.decode('utf-8', errors='replace')}",
                flush=True,
            )

            self.send_response(mode)
            if mode == 302:
                self.send_header("Location", "http://169.254.169.254/latest/meta-data/")
            self.send_header("Content-Type", "application/json")
            resp_body = json.dumps(
                {"receiver_status": mode, "hmac": hmac_status}
            ).encode("utf-8")
            self.send_header("Content-Length", str(len(resp_body)))
            self.end_headers()
            self.wfile.write(resp_body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    return ReceiverHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="HookGuard local mock webhook receiver.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9000)
    parser.add_argument("--mode", type=int, default=200, choices=[200, 302, 400, 429, 500])
    parser.add_argument("--secret", default=None, help="Endpoint signing_secret for HMAC verification.")
    args = parser.parse_args()

    server = HTTPServer((args.host, args.port), make_handler(args.mode, args.secret))
    print(
        f"Listening on http://{args.host}:{args.port} (mode={args.mode}, hmac_check={args.secret is not None})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nReceiver stopped.", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
