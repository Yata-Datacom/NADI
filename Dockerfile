# NADT Web 控制台 — FastAPI 单进程（API + 同进程静态控制台）
FROM python:3.11-slim

WORKDIR /app

# 依赖先行（纯 Python，无需编译工具链）
COPY requirements-web.txt ./
RUN pip install --no-cache-dir -r requirements-web.txt

# 源码：核心引擎（库）+ server + 前端 + 模板
COPY pyproject.toml ./
COPY nadt.py nadt2.py ./
COPY nadt2_lib/ ./nadt2_lib/
COPY nadt_web/ ./nadt_web/
COPY web_frontend/ ./web_frontend/
COPY templates/ ./templates/

# 数据目录与非 root 运行用户
RUN mkdir -p /app/data && \
    useradd --create-home --shell /usr/sbin/nologin nadt && \
    chown -R nadt:nadt /app
USER nadt

EXPOSE 8000

ENV PYTHONPATH=/app \
    NADT_DATA_DIR=/app/data

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request,os; urllib.request.urlopen('http://localhost:%s/api/v1/health' % os.environ.get('API_PORT','8000'))" || exit 1

# 生产：单 worker；端口 API_PORT（默认 8000），密钥与口令由编排层注入
CMD sh -c 'python -m uvicorn nadt_web.main:app --host "${NADT_HOST:-0.0.0.0}" --port "${API_PORT:-8000}"'
