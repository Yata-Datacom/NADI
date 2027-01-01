"""环境配置：API_PORT / NADI_HOST / NADI_DATA_DIR（全部惰性读取，便于测试注入）。"""
from __future__ import annotations

import os


def api_port() -> int:
    """API 监听端口：API_PORT 环境变量，默认 8000。"""
    raw = os.environ.get("API_PORT", "8000").strip()
    try:
        port = int(raw)
    except ValueError:
        raise RuntimeError(f"API_PORT 必须是整数，当前值: {raw!r}")
    if not (1 <= port <= 65535):
        raise RuntimeError(f"API_PORT 超出范围 1-65535: {port}")
    return port


def api_host() -> str:
    """默认只绑回环（学 netinspectd 安全红线）；docker 编排层显式注入 0.0.0.0。"""
    return os.environ.get("NADI_HOST", "127.0.0.1").strip() or "127.0.0.1"


def data_dir() -> str:
    """项目/输出数据目录：NADI_DATA_DIR 环境变量，默认 ./data。"""
    return os.environ.get("NADI_DATA_DIR", "").strip() or "./data"
