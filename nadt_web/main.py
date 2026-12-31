"""NADT Web API — FastAPI 单进程：REST API + 同进程静态控制台（学 Jalur web）。

  - REST API（/api/v1/*，JWT 鉴权，health/login 除外）
  - GET / 同进程挂载 web_frontend/（SPA 外壳），免反代、免 CORS
  - 自动文档 /docs、/redoc
  - 数据目录 NADT_DATA_DIR（默认 ./data）：projects/*.nadt + output/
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
from .services.nadt_service import NadtService

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

FRONTEND_DIR = Path(__file__).resolve().parents[1] / "web_frontend"


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用生命周期：初始化服务层；关闭时优雅停掉 TFTP。"""
    service = NadtService.get_instance()
    service.initialize(os.environ.get("NADT_DATA_DIR", "") or data_dir())
    app.state.service = service
    logger.info("NADT Web API 启动，数据目录: %s", service.data_dir)
    yield
    service.shutdown()
    logger.info("NADT Web API 已关闭")


def create_app() -> FastAPI:
    app = FastAPI(
        title="NADT Web API",
        description="NADT 交换机零接触部署 — Web 控制台后端",
        version=__version__,
        lifespan=lifespan,
    )
    app.include_router(public_router)
    app.include_router(router, dependencies=[Depends(get_current_user)])

    # 同进程静态挂载（GET / → SPA 外壳；/static/* → 前端资源）
    if (FRONTEND_DIR / "index.html").is_file():
        app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)),
                  name="static")

        @app.get("/", include_in_schema=False)
        def index() -> FileResponse:
            return FileResponse(str(FRONTEND_DIR / "index.html"))
    else:  # pragma: no cover - 仓库内前端必然存在
        logger.warning("未找到 web_frontend/index.html，仅提供 API")

    return app


app = create_app()
