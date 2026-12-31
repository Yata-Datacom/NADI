"""NadtService：项目库编排（列表/创建/读写/校验/生成/TFTP 控制）。

设计约定：
  * 数据目录（NADT_DATA_DIR）是单一事实源：projects/*.nadt + output/；
    内存只持缓存，按 mtime 失效，任何写操作立即落盘；
  * 每项目一把锁，避免同项目并发写冲突（桌面端勿与 web 同开同一项目）；
  * 凭据 write-only：对外 payload 一律脱敏（MASK），更新时 ****** 或缺省保留旧值；
  * 生成输出强制落在数据目录 output/ 下（不写仓库目录、不写任意路径）。
"""
from __future__ import annotations

import os
import re
import secrets
import threading
from dataclasses import asdict

import nadt
from nadt2_lib import services as core
from nadt2_lib.model import Credential, Project, Settings

MASK = "******"
_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$")
_SETTINGS_KEYS = frozenset(Settings().to_dict().keys())


class ProjectNotFound(Exception):
    """项目不存在。"""


class ProjectBusy(Exception):
    """项目文件被并发修改（mtime 变化），拒绝覆盖。"""


def _safe_filename(name: str) -> str:
    """清洗项目 id/文件名：只留字母数字与 ._-，拒绝路径穿越。"""
    name = os.path.basename(str(name).strip())
    name = re.sub(r"[^A-Za-z0-9_.-]+", "_", name)
    if not name or name.startswith("."):
        raise ValueError("非法名称")
    return name[:121]


class NadtService:
    _instance: "NadtService | None" = None
    _init_lock = threading.Lock()

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._cache: dict[str, tuple[int, Project]] = {}   # id → (mtime_ns, project)
        self._proj_locks: dict[str, threading.Lock] = {}
        self._tftp = None
        self.data_dir = ""

    @classmethod
    def get_instance(cls) -> "NadtService":
        with cls._init_lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

    # ── 生命周期 ──

    def initialize(self, data_dir: str) -> None:
        with self._lock:
            self.data_dir = os.path.abspath(data_dir)
            os.makedirs(self.projects_dir, exist_ok=True)
            os.makedirs(self.output_dir, exist_ok=True)
            self._cache.clear()

    def shutdown(self) -> None:
        """优雅关闭：停掉内置 TFTP 服务器。"""
        with self._lock:
            if self._tftp is not None:
                try:
                    self._tftp.stop()
                except Exception:      # pragma: no cover - 关闭路径尽力而为
                    pass
                self._tftp = None

    @property
    def projects_dir(self) -> str:
        return os.path.join(self.data_dir, "projects")

    @property
    def output_dir(self) -> str:
        return os.path.join(self.data_dir, "output")

    # ── 项目加载 ──

    def _path_for(self, pid: str) -> str:
        pid = _safe_filename(pid)
        return os.path.join(self.projects_dir, pid + ".nadt")

    def _lock_for(self, pid: str) -> threading.Lock:
        with self._lock:
            return self._proj_locks.setdefault(pid, threading.Lock())

    def _load(self, pid: str) -> Project:
        path = self._path_for(pid)
        if not os.path.isfile(path):
            raise ProjectNotFound(pid)
        mtime = os.stat(path).st_mtime_ns
        cached = self._cache.get(pid)
        if cached and cached[0] == mtime:
            return cached[1]
        project = Project.load(path)
        self._cache[pid] = (mtime, project)
        return project

    def _save(self, project: Project, pid: str | None = None) -> None:
        pid = pid or _safe_filename(project.name)
        project.save(self._path_for(pid))
        path = self._path_for(pid)
        self._cache[pid] = (os.stat(path).st_mtime_ns, project)

    # ── 对外操作（全部返回 JSON 安全结构）──

    def list_projects(self) -> list[dict]:
        with self._lock:
            items = []
            for fname in sorted(os.listdir(self.projects_dir)):
                if not fname.endswith(".nadt"):
                    continue
                pid = fname[:-len(".nadt")]
                try:
                    p = self._load(pid)
                except (ValueError, OSError):
                    continue
                items.append({
                    "id": pid,
                    "name": p.name,
                    "modified": p.modified,
                    "device_count": len(p.devices),
                    "template_count": len(p.templates),
                })
            return items

    def create_project(self, name: str) -> dict:
        name = str(name).strip()
        if not name:
            raise ValueError("项目名称不能为空")
        with self._lock:
            base = _safe_filename(name)
            if base.strip("_") == "":      # 名称全为非 ASCII 等被清洗字符：生成兜底 id
                base = f"proj_{secrets.token_hex(4)}"
            pid, seq = base, 2
            while os.path.exists(self._path_for(pid)):
                pid = f"{base}_{seq}"
                seq += 1
            project = Project.create_default(name=name)
            self._save(project, pid)
        return {"id": pid, "name": name}

    def get_project(self, pid: str) -> dict:
        """项目详情；凭据值脱敏为 ******（write-only 红线）。"""
        project = self._load(pid)
        return {
            "id": _safe_filename(pid),
            "name": project.name,
            "created": project.created,
            "modified": project.modified,
            "devices": project.devices,
            "columns": project.columns(),
            "templates": {n: {"text": t.text, "type": t.type_name}
                          for n, t in project.templates.items()},
            "variables": dict(project.variables),
            "credentials": {k: {"label": c.label, "value": MASK}
                            for k, c in project.credentials.items()},
            "settings": project.settings.to_dict(),
            "last_generation": project.last_generation or {},
        }

    def update_project(self, pid: str, payload: dict) -> dict:
        """更新项目；凭据只写：值为 ****** 或缺省时保留旧值。"""
        pid = _safe_filename(pid)
        with self._lock_for(pid):
            project = self._load(pid)
            if "name" in payload and payload["name"]:
                project.name = str(payload["name"]).strip()
            if payload.get("devices") is not None:
                devices = payload["devices"]
                if not isinstance(devices, list):
                    raise ValueError("devices 必须是列表")
                project.devices = [dict(d) for d in devices if isinstance(d, dict)]
            if payload.get("templates") is not None:
                templates = payload["templates"]
                if not isinstance(templates, dict):
                    raise ValueError("templates 必须是对象")
                project.templates = {}
                for tname, tdata in templates.items():
                    tdata = tdata or {}
                    project.add_template(str(tname), str(tdata.get("text", "")),
                                         str(tdata.get("type", "")))
            if payload.get("variables") is not None:
                project.variables = {str(k): str(v)
                                     for k, v in (payload["variables"] or {}).items()}
            if payload.get("type_map") is not None:
                project.type_map = {str(k): str(v)
                                    for k, v in (payload["type_map"] or {}).items()}
            if payload.get("settings") is not None:
                clean = {k: v for k, v in (payload["settings"] or {}).items()
                         if k in _SETTINGS_KEYS}
                for k, v in clean.items():
                    setattr(project.settings, k, v)
            if payload.get("credentials") is not None:
                for key, value in (payload["credentials"] or {}).items():
                    key = str(key).strip()
                    if not key or value == MASK or value is None:
                        continue        # 脱敏值回传 = 保留旧值
                    old = project.credentials.get(key)
                    project.credentials[key] = Credential(
                        key=key, value=str(value),
                        label=(old.label if old and getattr(old, "label", "")
                               else key))
            project.mark_dirty()
            self._save(project, pid)
        return self.get_project(pid)

    def delete_project(self, pid: str) -> None:
        pid = _safe_filename(pid)
        with self._lock_for(pid):
            path = self._path_for(pid)
            if not os.path.isfile(path):
                raise ProjectNotFound(pid)
            os.remove(path)
            with self._lock:
                self._cache.pop(pid, None)

    def save_project(self, pid: str) -> dict:
        pid = _safe_filename(pid)
        with self._lock_for(pid):
            project = self._load(pid)
            self._save(project, pid)
        return {"saved": True, "id": pid}

    # ── 校验 / 生成 ──

    def validate(self, pid: str, template: str | None = None) -> dict:
        project = self._load(pid)
        issues = core.Validator(project, template).validate()
        return {"issues": [asdict(i) for i in issues],
                "error_count": sum(1 for i in issues if i.severity == "error")}

    def _out_dir(self, project: Project, template_name: str) -> str:
        return os.path.join(self.output_dir, _safe_filename(project.name))

    def plan(self, pid: str, template: str | None = None) -> dict:
        """生成预演（不落盘）：文件清单 + 状态统计 + 错误。"""
        project = self._load(pid)
        gen = core.Generator(project, template,
                             out_dir=self._out_dir(project, template or ""))
        plan = gen.plan()
        return {
            "out_dir": plan.out_dir,
            "template": plan.template_name,
            "total": len(plan.files),
            "added": plan.added,
            "changed": plan.changed,
            "unchanged": plan.unchanged,
            "writable": plan.writable,
            "errors": list(plan.errors),
            "warnings": list(plan.warnings),
            "files": [{"name": f.name, "status": f.status, "error": f.error,
                       "device_index": f.device_index} for f in plan.files],
        }

    def generate(self, pid: str, template: str | None = None) -> dict:
        """确认写盘：强制输出到数据目录 output/<项目名>/。"""
        pid = _safe_filename(pid)
        with self._lock_for(pid):
            project = self._load(pid)
            out_dir = self._out_dir(project, template or "")
            gen = core.Generator(project, template, out_dir=out_dir)
            plan = gen.plan()
            result = gen.write(plan)
            self._save(project, pid)
        result["out_dir"] = out_dir
        return result

    def outputs(self, pid: str) -> dict:
        project = self._load(pid)
        last = project.last_generation or {}
        out_dir = last.get("out_dir") or self._out_dir(project, "")
        files = []
        if os.path.isdir(out_dir):
            for fname in sorted(os.listdir(out_dir)):
                fpath = os.path.join(out_dir, fname)
                if os.path.isfile(fpath):
                    files.append({"name": fname,
                                  "size": os.path.getsize(fpath)})
        return {"out_dir": out_dir, "files": files,
                "generated_at": last.get("time", "")}

    def read_output(self, pid: str, name: str) -> tuple[str, str]:
        """读取生成文件内容；name 拒绝路径穿越。返回 (文件名, 内容)。"""
        project = self._load(pid)
        last = project.last_generation or {}
        out_dir = last.get("out_dir") or self._out_dir(project, "")
        name = _safe_filename(name)
        path = os.path.join(out_dir, name)
        real = os.path.realpath(path)
        if not real.startswith(os.path.realpath(out_dir) + os.sep):
            raise ValueError("非法文件路径")
        if not os.path.isfile(real):
            raise ProjectNotFound(name)
        with open(real, "r", encoding="utf-8", errors="replace") as fh:
            return name, fh.read()

    # ── DHCP / TFTP ──

    def dhcp_snippet(self, tftp_ip: str, bootfile: str = "", mgmt_vlan: str = "11",
                     network: str = "192.168.100.0", gateway: str = "192.168.100.254",
                     mode: str = "67", fileserver_url: str = "") -> str:
        kwargs = {}
        if bootfile:
            kwargs["bootfile"] = bootfile
        return nadt.dhcp_snippet(tftp_ip, mgmt_vlan=mgmt_vlan, network=network,
                                 gateway=gateway, mode=mode,
                                 fileserver_url=fileserver_url, **kwargs)

    def tftp_start(self, root: str = "", port: int = 69,
                   max_concurrent: int = 500) -> dict:
        with self._lock:
            if self._tftp is not None and self._tftp.running:
                return {"running": True, "message": "TFTP 已在运行"}
            root = (root or "").strip() or self.output_dir
            root = os.path.realpath(root)
            data_real = os.path.realpath(self.data_dir)
            if not (root == data_real or root.startswith(data_real + os.sep)):
                raise ValueError("TFTP 根目录必须位于数据目录内")
            if not os.path.isdir(root):
                raise ValueError(f"目录不存在: {root}")
            server = nadt.TFTPServer(root, port=int(port),
                                     max_concurrent=int(max_concurrent))
            server.start()
            if not server.running:
                raise RuntimeError("TFTP 启动失败（端口被占用？）")
            self._tftp = server
            return {"running": True, "root": root, "port": int(port)}

    def tftp_stop(self) -> dict:
        with self._lock:
            if self._tftp is not None:
                self._tftp.stop()
                self._tftp = None
            return {"running": False}

    def tftp_status(self) -> dict:
        with self._lock:
            if self._tftp is None:
                return {"running": False}
            return {"running": bool(self._tftp.running),
                    "port": self._tftp.port, "root": self._tftp.root_dir,
                    "deployed_count": len(self._tftp.deployed)}
