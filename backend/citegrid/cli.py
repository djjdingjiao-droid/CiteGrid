"""CLI entry point for CiteGrid."""

from __future__ import annotations

import argparse
import socket
import sys
import threading
import webbrowser

import uvicorn


def _is_wildcard_host(host: str) -> bool:
    return host in ("0.0.0.0", "::")


def _format_browser_url(host: str, port: int) -> str:
    if host == "0.0.0.0":
        return f"http://127.0.0.1:{port}"
    if host == "::":
        return f"http://[::1]:{port}"
    if ":" in host and not host.startswith("["):
        return f"http://[{host}]:{port}"
    return f"http://{host}:{port}"


def _find_available_port(host: str, start_port: int, max_tries: int = 20) -> int:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    for offset in range(max_tries):
        port = start_port + offset
        if port > 65535:
            break
        with socket.socket(family, socket.SOCK_STREAM) as sock:
            # Windows 下 SO_REUSEADDR 会允许绑定已被占用的端口，仅在非 Windows 平台启用
            if sys.platform != "win32":
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((host, port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"无法在 {host} 上找到可用端口（已尝试 {start_port}..{min(65535, start_port + max_tries - 1)}）")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="citegrid",
        description="Start the CiteGrid local document extraction and visual review workbench.",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not open a browser window automatically",
    )
    args = parser.parse_args(argv)

    if not (1 <= args.port <= 65535):
        parser.error("--port 必须在 1 到 65535 之间")

    if _is_wildcard_host(args.host):
        print(
            f"⚠️  [安全警告] 当前监听 {args.host}，局域网内其他设备可无鉴权访问本服务，请勿在公共网络使用。",
            file=sys.stderr,
        )

    try:
        port = _find_available_port(args.host, args.port)
    except RuntimeError as exc:
        print(f"❌ {exc}", file=sys.stderr)
        raise SystemExit(1) from exc

    if port != args.port:
        print(f"ℹ️  端口 {args.port} 已被占用，自动顺延至 {port}")

    url = _format_browser_url(args.host, port)
    print(f"🚀 CiteGrid is running at {url}")

    if not args.no_browser:
        timer = threading.Timer(0.8, lambda: webbrowser.open(url))
        timer.daemon = True
        timer.start()

    uvicorn.run("citegrid.app:app", host=args.host, port=port)


if __name__ == "__main__":
    main()
