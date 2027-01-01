"""前端目录选择：默认 frontend_local/（Deck），NADI_FRONTEND_DIR 可覆盖，
frontend_local/ 缺失时回退 web_frontend/（保留作回退，不删代码）。
"""
from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import secrets as _secrets


def test_frontend_dir_default_is_deck(monkeypatch):
    monkeypatch.delenv("NADI_FRONTEND_DIR", raising=False)
    from nadi_web.main import frontend_dir
    assert frontend_dir().name == "frontend_local"
    assert (frontend_dir() / "index.html").is_file()


def test_frontend_dir_falls_back_to_web_frontend(tmp_path, monkeypatch):
    """frontend_local/ 缺失时回退 web_frontend/（回退目录保留）。"""
    monkeypatch.delenv("NADI_FRONTEND_DIR", raising=False)
    from nadi_web import main
    fake_repo = tmp_path / "repo"
    (fake_repo / "nadi_web").mkdir(parents=True)
    (fake_repo / "web_frontend").mkdir()
    (fake_repo / "web_frontend" / "index.html").write_text("<html>old</html>")
    monkeypatch.setattr(main, "__file__", str(fake_repo / "nadi_web" / "main.py"))
    assert main.frontend_dir().name == "web_frontend"


def test_frontend_dir_override_serves_custom_index(tmp_path, monkeypatch):
    fe = tmp_path / "fe"
    fe.mkdir()
    (fe / "index.html").write_text("<html>local frontend</html>", encoding="utf-8")
    monkeypatch.setenv("NADI_FRONTEND_DIR", str(fe))
    monkeypatch.setenv("NADI_SECRET_KEY", _secrets.token_hex(24))
    monkeypatch.setenv("NADI_DATA_DIR", str(tmp_path / "data"))
    from fastapi.testclient import TestClient
    from nadi_web.main import create_app
    with TestClient(create_app()) as c:
        r = c.get("/")
        assert r.status_code == 200
        assert "local frontend" in r.text
        # 静态挂载同样指向覆盖目录
        r2 = c.get("/static/index.html")
        assert r2.status_code == 200
        assert "local frontend" in r2.text
