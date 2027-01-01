"""NADI Web API — FastAPI 单进程：REST API + 同进程静态控制台（学 Jalur web）。

  - REST API（/api/v1/*，JWT 鉴权，health/login 除外）
  - GET / 同进程挂载前端目录（默认 frontend_local/ Deck；NADI_FRONTEND_DIR 可覆盖；
    frontend_local/ 缺失时回退 web_frontend/），免反代、免 CORS
  - 自动文档 /docs、/redoc
  - 数据目录 NADI_DATA_DIR（默认 ./data）：projects/*.nadi + output/
"""
from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .api.v1.routes import public_router, router
from .config import data_dir
from .deps import get_current_user
from .services.nadi_service import NadtService

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

def frontend_dir() -> Path:
    """前端静态目录：NADI_FRONTEND_DIR 可指向独立目录覆盖。

    未设置时默认 frontend_local/（Deck）；该目录缺失时回退 web_frontend/（保留作回退）。
    每次 create_app() 时读取（便于测试/多前端并存注入）。
    """
    override = os.environ.get("NADI_FRONTEND_DIR", "").strip()
    if override:
        return Path(override)
    repo = Path(__file__).resolve().parents[1]
    local = repo / "frontend_local"
    if (local / "index.html").is_file():
        return local
    return repo / "web_frontend"


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用生命周期：初始化服务层；关闭时优雅停掉 TFTP。"""
    service = NadtService.get_instance()
    service.initialize(os.environ.get("NADI_DATA_DIR", "") or data_dir())
    app.state.service = service
    logger.info("NADI Web API 启动，数据目录: %s", service.data_dir)
    yield
    service.shutdown()
    logger.info("NADI Web API 已关闭")


def create_app() -> FastAPI:
    app = FastAPI(
        title="NADI Web API",
        description="NADI 交换机零接触部署 — Web 控制台后端",
        version=__version__,
        lifespan=lifespan,
    )
    app.include_router(public_router)
    app.include_router(router, dependencies=[Depends(get_current_user)])

    # 同进程静态挂载（GET / → SPA 外壳；/static/* → 前端资源）
    fdir = frontend_dir()
    if (fdir / "index.html").is_file():
        app.mount("/static", StaticFiles(directory=str(fdir)),
                  name="static")

        @app.get("/", include_in_schema=False)
        def index() -> FileResponse:
            return FileResponse(str(fdir / "index.html"))
    else:  # pragma: no cover - 仓库内前端必然存在
        logger.warning("未找到 web_frontend/index.html，仅提供 API")

    return app


app = create_app()
