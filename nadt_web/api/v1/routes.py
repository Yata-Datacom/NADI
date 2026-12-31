"""/api/v1 路由层：薄路由，校验 + 调服务层；鉴权由 main.py 的依赖统一注入。

public_router：免鉴权（health / login）；router：需要 Bearer JWT。
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException
from fastapi import Depends
from pydantic import BaseModel, Field

from ... import __version__
from ...auth import authenticate, create_access_token, login_enabled
from ...deps import get_current_user
from ...services.nadt_service import NadtService, ProjectNotFound

logger = logging.getLogger(__name__)

public_router = APIRouter(prefix="/api/v1")
router = APIRouter(prefix="/api/v1")


def get_service() -> NadtService:
    return NadtService.get_instance()


# ── 请求模型 ──

class LoginIn(BaseModel):
    username: str = ""
    password: str = ""


class ProjectCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class ProjectUpdateIn(BaseModel):
    name: str | None = None
    devices: list[dict] | None = None
    templates: dict[str, dict] | None = None
    variables: dict[str, str] | None = None
    type_map: dict[str, str] | None = None
    settings: dict | None = None
    credentials: dict[str, str] | None = None


class DhcpIn(BaseModel):
    tftp_ip: str = Field(min_length=7, max_length=45)
    bootfile: str = ""
    mgmt_vlan: str = "11"
    network: str = "192.168.100.0"
    gateway: str = "192.168.100.254"
    mode: str = "67"
    fileserver_url: str = ""


class TftpStartIn(BaseModel):
    root: str = ""
    port: int = Field(default=69, ge=1, le=65535)
    max_concurrent: int = Field(default=500, ge=1, le=10000)


# ── 免鉴权 ──

@public_router.get("/health")
def health() -> dict:
    """健康检查（免鉴权）。"""
    return {"status": "ok", "app": "nadt-web", "version": __version__}


@public_router.post("/auth/login")
def login(body: LoginIn) -> dict:
    """用户名/口令换 JWT；口令未配置时端点整体关闭。"""
    if not login_enabled():
        raise HTTPException(status_code=403,
                            detail="登录未配置：请设置 NADT_ADMIN_PASSWORD 环境变量")
    if not authenticate(body.username, body.password):
        raise HTTPException(status_code=401, detail="用户名或口令错误")
    token = create_access_token(body.username or "admin")
    return {"access_token": token, "token_type": "bearer",
            "username": body.username or "admin"}


# ── 需要鉴权 ──

@router.get("/auth/me")
def me(user: dict = Depends(get_current_user)) -> dict:
    return user or {}


@router.get("/projects")
def list_projects() -> dict:
    return {"projects": get_service().list_projects()}


@router.post("/projects")
def create_project(body: ProjectCreateIn) -> dict:
    try:
        return get_service().create_project(body.name)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/projects/{pid}")
def get_project(pid: str) -> dict:
    try:
        return get_service().get_project(pid)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.put("/projects/{pid}")
def update_project(pid: str, body: ProjectUpdateIn) -> dict:
    try:
        return get_service().update_project(pid, body.model_dump(exclude_unset=True))
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/projects/{pid}")
def delete_project(pid: str) -> dict:
    try:
        get_service().delete_project(pid)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"deleted": True, "id": pid}


@router.post("/projects/{pid}/save")
def save_project(pid: str) -> dict:
    try:
        return get_service().save_project(pid)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")


@router.post("/projects/{pid}/validate")
def validate_project(pid: str, template: str = "") -> dict:
    try:
        return get_service().validate(pid, template or None)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")


@router.post("/projects/{pid}/plan")
def plan_project(pid: str, template: str = "") -> dict:
    try:
        return get_service().plan(pid, template or None)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")


@router.post("/projects/{pid}/generate")
def generate_project(pid: str, template: str = "") -> dict:
    try:
        return get_service().generate(pid, template or None)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")


@router.get("/projects/{pid}/outputs")
def list_outputs(pid: str) -> dict:
    try:
        return get_service().outputs(pid)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="项目不存在")


@router.get("/projects/{pid}/outputs/{name}")
def get_output(pid: str, name: str):
    from fastapi.responses import PlainTextResponse
    try:
        fname, content = get_service().read_output(pid, name)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="文件不存在")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return PlainTextResponse(content, media_type="text/plain; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@router.post("/dhcp/snippet")
def dhcp_snippet(body: DhcpIn) -> dict:
    """DHCP option 66/67（或华为 66/146 EasyDeploy）配置片段。"""
    if body.mode not in ("67", "146"):
        raise HTTPException(status_code=400, detail="mode 只能是 67 或 146")
    try:
        snippet = get_service().dhcp_snippet(
            body.tftp_ip, bootfile=body.bootfile, mgmt_vlan=body.mgmt_vlan,
            network=body.network, gateway=body.gateway, mode=body.mode,
            fileserver_url=body.fileserver_url)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"snippet": snippet, "mode": body.mode}


@router.post("/tftp/start")
def tftp_start(body: TftpStartIn) -> dict:
    try:
        return get_service().tftp_start(body.root, body.port, body.max_concurrent)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/tftp/stop")
def tftp_stop() -> dict:
    return get_service().tftp_stop()


@router.get("/tftp/status")
def tftp_status() -> dict:
    return get_service().tftp_status()
