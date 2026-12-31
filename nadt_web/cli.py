"""python -m nadt_web — 启动 web 服务（API_PORT 默认 8000，默认只绑回环）。"""
from __future__ import annotations

import argparse

import uvicorn

from .config import api_host, api_port


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="nadt_web",
        description="NADT Web 控制台服务（REST API + 静态控制台）")
    parser.add_argument("--host", default=None,
                        help="监听地址（默认 NADT_HOST 或 127.0.0.1）")
    parser.add_argument("--port", type=int, default=None,
                        help="监听端口（默认 API_PORT 或 8000）")
    args = parser.parse_args(argv)
    host = args.host or api_host()
    port = args.port if args.port is not None else api_port()
    uvicorn.run("nadt_web.main:app", host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
