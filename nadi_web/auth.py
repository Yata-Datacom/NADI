"""认证模块：JWT 签发与验证（NADI web，约定沿用 Jalur web auth.py）。

安全约定：
  * SECRET_KEY 必须来自环境变量 NADI_SECRET_KEY；缺失或短于 32 字节拒绝签发/验证
    （HS256 要求 ≥256 bit，RFC 7518 §3.2；不回退硬编码默认值）。
  * 登录口令来自环境变量 NADI_ADMIN_USER（默认 admin）/ NADI_ADMIN_PASSWORD；
    口令未配置时登录端点整体关闭（403），防止匿名铸票。
  * PyJWT 是硬依赖（requirements-web.txt 已列）；缺失直接报错，不静默降级。
"""
from __future__ import annotations

import hmac
import os
from datetime import datetime, timedelta, timezone
from typing import Optional

try:
    import jwt
except ImportError as exc:      # pragma: no cover - 依赖缺失属于部署错误
    raise RuntimeError(
        "缺少 PyJWT：pip install PyJWT（或安装 requirements-web.txt）") from exc

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24  # 24 小时


def secret_key() -> str:
    key = os.environ.get("NADI_SECRET_KEY", "")
    if not key:
        raise RuntimeError(
            "未设置 NADI_SECRET_KEY：请生成强随机密钥并写入环境变量"
            "（例：python -c \"import secrets; print(secrets.token_hex(32))\"）")
    if len(key.encode("utf-8")) < 32:
        raise RuntimeError(
            "NADI_SECRET_KEY 强度不足：HS256 要求密钥至少 32 字节"
            "（例：python -c \"import secrets; print(secrets.token_hex(32))\"）")
    return key


def admin_credentials() -> tuple[str, str]:
    return (os.environ.get("NADI_ADMIN_USER", "").strip() or "admin",
            os.environ.get("NADI_ADMIN_PASSWORD", ""))


def login_enabled() -> bool:
    return bool(admin_credentials()[1])


def authenticate(username: str, password: str) -> bool:
    """常量时间比较；口令未配置时一律拒绝。"""
    user, expected = admin_credentials()
    if not expected:
        return False
    return (hmac.compare_digest(str(username), user)
            and hmac.compare_digest(str(password), expected))


def create_access_token(username: str, role: str = "admin") -> str:
    expire = datetime.now(timezone.utc) + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": username,
        "role": role,
        "exp": expire,
        "iat": datetime.now(timezone.utc),
    }
    return jwt.encode(payload, secret_key(), algorithm=ALGORITHM)


def verify_token(token: str) -> Optional[dict]:
    """验证 token 并返回用户信息；无效/过期返回 None。"""
    try:
        payload = jwt.decode(token, secret_key(), algorithms=[ALGORITHM])
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None
    sub = payload.get("sub")
    if not sub:
        return None
    return {"username": str(sub), "role": payload.get("role", "admin")}
