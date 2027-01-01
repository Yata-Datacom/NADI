"""NADI Web 控制台冒烟测试：鉴权全流程 + 核心 API + 安全红线。

约定（与 tests/conftest.py 一致）：
  * 只用虚构数据（SW-1-1F、192.0.2.x、ESN 0000-1111-2222）；
  * 绝不往仓库目录写：数据目录 monkeypatch 到 tmp_path。
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import secrets as _secrets


def _test_secret() -> str:
    """48 字节测试密钥（程序化生成，避免字面量被工具掩码）。"""
    return _secrets.token_hex(24)


def _test_password() -> str:
    return "pw-" + _secrets.token_hex(8)


SECRET = _test_secret()
PASSWORD = _test_password()


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """每个用例独立数据目录 + 注入的测试密钥/口令。"""
    monkeypatch.setenv("NADI_SECRET_KEY", SECRET)
    monkeypatch.setenv("NADI_ADMIN_USER", "admin")
    monkeypatch.setenv("NADI_ADMIN_PASSWORD", PASSWORD)
    monkeypatch.setenv("NADI_DATA_DIR", str(tmp_path / "data"))
    from fastapi.testclient import TestClient
    from nadi_web.main import create_app
    with TestClient(create_app()) as c:
        yield c


def _login(client) -> dict:
    r = client.post("/api/v1/auth/login",
                    json={"username": "admin", "password": PASSWORD})
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + r.json()["access_token"]}


def _make_project(client, h: dict, devices=None) -> str:
    r = client.post("/api/v1/projects", json={"name": "冒烟方案"}, headers=h)
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    assert pid and pid != "_", f"项目 id 不应是清洗兜底字符: {pid!r}"
    if devices is not None:
        u = client.put(f"/api/v1/projects/{pid}",
                       json={"devices": devices}, headers=h)
        assert u.status_code == 200, u.text
    return pid


DEV = {"hostname": "SW-1-1F", "type": "access", "esn": "0000-1111-2222"}


# ── 鉴权 ──

def test_health_no_auth(client):
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"
    assert r.json()["version"]


def test_protected_without_token_401(client):
    for path in ("/api/v1/projects", "/api/v1/auth/me", "/api/v1/tftp/status"):
        assert client.get(path).status_code == 401, path


def test_bad_token_401(client):
    r = client.get("/api/v1/projects",
                   headers={"Authorization": "Bearer not-a-jwt"})
    assert r.status_code == 401


def test_login_wrong_password_401(client):
    r = client.post("/api/v1/auth/login",
                    json={"username": "admin", "password": "***"})
    assert r.status_code == 401


def test_login_issues_jwt(client):
    r = client.post("/api/v1/auth/login",
                    json={"username": "admin", "password": PASSWORD})
    assert r.status_code == 200
    body = r.json()
    assert body["token_type"] == "bearer"
    import jwt as pyjwt
    payload = pyjwt.decode(body["access_token"], SECRET, algorithms=["HS256"])
    assert payload["sub"] == "admin"
    assert "exp" in payload


def test_login_disabled_without_password(client, monkeypatch):
    monkeypatch.delenv("NADI_ADMIN_PASSWORD")
    r = client.post("/api/v1/auth/login",
                    json={"username": "admin", "password": PASSWORD})
    assert r.status_code == 403


def test_weak_secret_key_rejected(client, monkeypatch):
    """密钥 <32 字节必须拒绝签发（HS256 RFC 7518 §3.2）。"""
    from nadi_web import auth
    monkeypatch.setenv("NADI_SECRET_KEY", " ***")
    with pytest.raises(RuntimeError, match="32 字节"):
        auth.create_access_token("admin")
    monkeypatch.setenv("NADI_SECRET_KEY", "")
    with pytest.raises(RuntimeError, match="NADI_SECRET_KEY"):
        auth.create_access_token("admin")


# ---- 项目 CRUD + 凭据脱敏 ----

def test_project_crud_and_credential_mask(client):
    h = _login(client)
    pid = _make_project(client, h, [DEV])
    # 写入凭据后 GET 必须脱敏
    u = client.put(f"/api/v1/projects/{pid}",
                   json={"credentials": {"radius_pwd": "Sup3r!secret"}},
                   headers=h)
    assert u.status_code == 200
    assert u.json()["credentials"]["radius_pwd"]["value"] == "******"
    # 脱敏值回传 = 保留旧值（不清空）
    u2 = client.put(f"/api/v1/projects/{pid}",
                    json={"credentials": {"radius_pwd": "******"}}, headers=h)
    assert u2.status_code == 200
    # 项目文件确实落盘且凭据不是明文
    data_dir = client.app.state.service.data_dir
    fpath = Path(data_dir) / "projects" / f"{pid}.nadi"
    assert fpath.is_file()
    text = fpath.read_text(encoding="utf-8")
    assert "Sup3r!secret" not in text
    # 删除
    d = client.delete(f"/api/v1/projects/{pid}", headers=h)
    assert d.status_code == 200
    assert client.get(f"/api/v1/projects/{pid}", headers=h).status_code == 404


def test_project_not_found(client):
    h = _login(client)
    assert client.get("/api/v1/projects/does-not-exist",
                      headers=h).status_code == 404


# ---- 校验 / 生成 ----

def test_validate_plan_generate_flow(client):
    h = _login(client)
    pid = _make_project(client, h, [DEV])
    v = client.post(f"/api/v1/projects/{pid}/validate", headers=h)
    assert v.status_code == 200
    assert isinstance(v.json()["issues"], list)
    p = client.post(f"/api/v1/projects/{pid}/plan", headers=h)
    assert p.status_code == 200
    pj = p.json()
    assert pj["total"] >= 1 and pj["added"] >= 1
    # 输出目录必须在数据目录内（不写仓库）
    assert pj["out_dir"].startswith(client.app.state.service.data_dir)
    g = client.post(f"/api/v1/projects/{pid}/generate", headers=h)
    assert g.status_code == 200
    assert "written" in g.json() and "errors" in g.json()
    o = client.get(f"/api/v1/projects/{pid}/outputs", headers=h)
    assert o.status_code == 200
    files = o.json()["files"]
    assert files, "生成后应有输出文件"
    # 下载第一个文件
    name = files[0]["name"]
    d = client.get(f"/api/v1/projects/{pid}/outputs/{name}", headers=h)
    assert d.status_code == 200 and d.text


def test_output_path_traversal_rejected(client):
    h = _login(client)
    pid = _make_project(client, h, [DEV])
    client.post(f"/api/v1/projects/{pid}/generate", headers=h)
    r = client.get(f"/api/v1/projects/{pid}/outputs/..%2F..%2Fnadt.py",
                   headers=h)
    assert r.status_code in (400, 404)


# ---- DHCP / TFTP ----

def test_dhcp_snippet(client):
    h = _login(client)
    r = client.post("/api/v1/dhcp/snippet",
                    json={"tftp_ip": "192.0.2.10"}, headers=h)
    assert r.status_code == 200
    snippet = r.json()["snippet"]
    assert "192.0.2.10" in snippet
    r2 = client.post("/api/v1/dhcp/snippet",
                     json={"tftp_ip": "192.0.2.10", "mode": "bad"}, headers=h)
    assert r2.status_code == 400


def test_tftp_start_stop_status(client):
    h = _login(client)
    st = client.get("/api/v1/tftp/status", headers=h)
    assert st.status_code == 200 and st.json()["running"] is False
    root = client.app.state.service.output_dir
    # port=0 由 pydantic ge=1 拦截
    r = client.post("/api/v1/tftp/start",
                    json={"root": root, "port": 0}, headers=h)
    assert r.status_code == 422
    # 根目录限制在数据目录内
    r2 = client.post("/api/v1/tftp/start",
                     json={"root": "/etc", "port": 16900}, headers=h)
    assert r2.status_code == 400
    # 正常启动/停止（高端口避免权限问题）
    r3 = client.post("/api/v1/tftp/start",
                     json={"root": root, "port": 16900}, headers=h)
    assert r3.status_code == 200 and r3.json()["running"] is True
    st2 = client.get("/api/v1/tftp/status", headers=h)
    assert st2.json()["running"] is True
    r4 = client.post("/api/v1/tftp/stop", headers=h)
    assert r4.status_code == 200 and r4.json()["running"] is False