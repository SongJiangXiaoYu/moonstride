"""Entry point: `python -m moonstride` starts the NDJSON JSON-RPC stdio server.

With ``MOONSTRIDE_GATEWAY=1`` (or config ``gateway.enabled``) the HTTP + SSE
network gateway (docs/rpc-protocol.md §网络传输映射) runs alongside stdio on
``MOONSTRIDE_GATEWAY_PORT`` (default 47820); stdio keeps working as before.
"""

from __future__ import annotations

import os
import sys
import threading

from moonstride.rpc import Kernel, serve_stdio

DEFAULT_GATEWAY_PORT = 47820


def _env_truthy(name: str) -> bool:
    return (os.environ.get(name) or "").strip().lower() in ("1", "true", "yes", "on")


def _start_gateway(kernel: Kernel) -> None:
    """Start the network gateway in a daemon thread when enabled."""
    from moonstride.gateway import create_server
    from moonstride.pairing import PairingManager

    config = kernel.config
    gateway_cfg = config.get("gateway") or {}
    enabled = _env_truthy("MOONSTRIDE_GATEWAY") or bool(gateway_cfg.get("enabled"))
    if not enabled:
        return

    try:
        port = int(
            os.environ.get("MOONSTRIDE_GATEWAY_PORT")
            or gateway_cfg.get("port")
            or DEFAULT_GATEWAY_PORT
        )
    except (TypeError, ValueError):
        port = DEFAULT_GATEWAY_PORT

    pairing = PairingManager(config)
    server = create_server(kernel, host="0.0.0.0", port=port, pairing=pairing)
    threading.Thread(
        target=server.serve_forever, daemon=True, name="gateway"
    ).start()
    print(
        f"gateway listening on 0.0.0.0:{server.server_address[1]}",
        file=sys.stderr,
        flush=True,
    )
    print(
        f"pairing code: {pairing.current_code()} (valid 10 min, single use)",
        file=sys.stderr,
        flush=True,
    )


def main() -> None:
    kernel = Kernel()
    _start_gateway(kernel)
    if _env_truthy("MOONSTRIDE_NO_STDIO"):
        # 守护模式：不开 stdio。桌面壳以 Stdio::null() 拉起时 stdin 立即 EOF，
        # serve_stdio 会把 EOF 当作退出信号导致内核秒退；此模式由网关常驻，
        # 直到进程被外部杀死（实测踩过的坑）。
        print("moonstride kernel running in no-stdio gateway mode", file=sys.stderr, flush=True)
        threading.Event().wait()
        return
    serve_stdio(kernel)


if __name__ == "__main__":
    main()
