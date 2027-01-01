"""阶段 2 双写钩子测试：env 未设/库缺失 → no-op；钩子调用形状（仅元数据、不含凭据）。"""

from __future__ import annotations

import json
import os
import sys
import types

import pytest

from nadi_lib import model


class _FakeStore:
    """记录 sync_local_tool 调用，替代真实共享文件。"""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.impl = None  # 可选覆盖：模拟共享文件异常等场景

    def sync_local_tool(self, tool, local_data, shared_path=None, **kwargs):
        if self.impl is not None:
            return self.impl(tool, local_data)
        self.calls.append((tool, local_data))
        return types.SimpleNamespace(added=[], updated=[], skipped=[])


@pytest.fixture
def fake_store(monkeypatch):
    fake = _FakeStore()
    module = types.ModuleType("inventory_store")
    module.sync_local_tool = fake.sync_local_tool
    monkeypatch.setitem(sys.modules, "inventory_store", module)
    return fake


def _project_with_device() -> model.Project:
    p = model.Project(name="sync-test")
    p.devices.append({"hostname": "sw-01", "type": "huawei", "mgmt_ip": "10.0.0.1"})
    return p


def test_save_without_env_is_noop(monkeypatch, tmp_path):
    monkeypatch.delenv("UNIFIED_INVENTORY_DIR", raising=False)
    p = _project_with_device()
    path = p.save(str(tmp_path / "p.nadi"))
    assert os.path.isfile(path)
    assert not (tmp_path / "unified_inventory.json").exists()


def test_save_with_env_but_library_missing_is_noop(monkeypatch, tmp_path):
    monkeypatch.setenv("UNIFIED_INVENTORY_DIR", str(tmp_path / "shared"))
    # sys.modules 置 None → import inventory_store 抛 ImportError
    monkeypatch.setitem(sys.modules, "inventory_store", None)
    p = _project_with_device()
    path = p.save(str(tmp_path / "p.nadi"))  # 不得抛异常
    assert os.path.isfile(path)


def test_sync_error_never_blocks_save(monkeypatch, tmp_path, fake_store):
    monkeypatch.setenv("UNIFIED_INVENTORY_DIR", str(tmp_path / "shared"))

    def _boom(tool, local_data, shared_path=None, **kwargs):
        raise RuntimeError("shared file exploded")

    fake_store.impl = _boom
    p = _project_with_device()
    path = p.save(str(tmp_path / "p.nadi"))  # 不得抛异常
    assert os.path.isfile(path)


def test_hook_call_shape_without_credentials(monkeypatch, tmp_path, fake_store):
    monkeypatch.setenv("UNIFIED_INVENTORY_DIR", str(tmp_path / "shared"))
    p = _project_with_device()
    # 凭据留在 Project.credentials，绝不进快照
    p.credentials["sw-01"] = model.Credential(key="sw-01", value="s3cr3t", protected=False)
    p.save(str(tmp_path / "p.nadi"))

    assert len(fake_store.calls) == 1
    tool, snapshot = fake_store.calls[0]
    assert tool == "nadi"
    assert snapshot["devices"][0]["hostname"] == "sw-01"
    assert snapshot["modified"]
    blob = json.dumps(snapshot, ensure_ascii=False)
    assert "s3cr3t" not in blob
    assert "credentials" not in snapshot
