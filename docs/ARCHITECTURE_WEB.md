# NADT Web 控制台改造方案（前后端分离）

> **状态（v2.1.0 改造中）**：方案已定，server+web 在 `bot/nadt-web-console` 分支实施；
> 桌面端（Tkinter）与 v1 CLI 保持可用，web 为新增形态，不一次性替换。

**参考架构**：Jalur v5.1.0（`docs/ARCHITECTURE_WEB.md`、`src/jalur_web/`）——
FastAPI 单进程 = REST API + 同进程挂载静态 SPA；原生 JS 前端无构建链；
JWT 鉴权、密钥 ≥32 字节强制、Docker/nginx 部署、`API_PORT` 可配置。

---

## 1. 目标与约束

把 NADT 从「Tkinter 桌面工具 + PyInstaller exe」扩展为**前后端分离的 server + web 控制台**：

- 后端：常驻 HTTP 服务（REST API），可远程访问、浏览器即用；
- 前端：浏览器控制台，静态资源由后端进程同进程提供（免反代、免 CORS）；
- **核心引擎保留为库**：`nadt2_lib/`（model/services/secrets）与 `nadt.py` 的
  渲染/TFTP/DHCP 函数不感知 web，桌面端继续直接调用；
- 硬性约束：现有 pytest 全绿不回归；exe/CLI 交付形态保留；
- 不连真实交换机即可测试（TestClient + `tmp_path` 数据目录）。

---

## 2. NADT 现状分析

### 2.1 入口与分层

```
nadt2.py                        # v2 薄壳 → nadt2_lib.ui.app:main()（Tkinter）
nadt.py                         # v1 单体（4760 行）：渲染引擎 build_switch_config、
                                #   TFTPServer（纯 stdlib RFC 1350）、dhcp_snippet、
                                #   以及 v1 的 Tkinter GUI（main()）
nadt2_lib/
├── model.py                    # Project(.nadt 文件)、Settings、Credential、Template、recent
├── secrets.py                  # 凭据保护：Windows DPAPI，其他平台显式降级 base64 明文
├── services.py                 # Validator / Generator（plan→diff→write）、批量操作、Excel
└── ui/                         # Tkinter：app / plan / deploy / project / dialogs / theme / widgets
templates/access-switch.cfg     # {{var}} 占位模板（华为接入交换机预置）
NADT.spec                       # PyInstaller onefile（Windows exe，无控制台）
tests/                          # pytest，conftest 守卫仓库目录不被写
```

### 2.2 关键结论（拆后端的依据）

1. **核心库已无 tkinter 依赖**：`model.py / services.py / secrets.py` 均不 import
   tkinter，可直接作为库被 FastAPI 服务层调用；
2. **但 `nadt.py` 顶层 import tkinter**：渲染引擎 `build_switch_config`、
   `TFTPServer`、`dhcp_snippet` 都在这个文件里 —— Linux 无 tkinter 环境
   （docker slim、CI）无法 `import nadt`。改造点：把 tkinter import 改为可选
   （try/except，GUI 路径不可用时提示而非崩溃），这是后端复用的最小前置改动；
3. **凭据是 write-only 红线**：`Credential.to_dict` 落盘即加密/base64 token，
   web API 必须沿用：GET 一律返回 `******`，POST 只进不出；
4. **Project 是文件型状态**（`.nadt` JSON），server 端以数据目录为单一事实源，
   内存只持缓存，写操作立即 `save()`；
5. **Generator 已是 plan/write 两段式**：web 侧天然映射为
   `POST /plan`（预演、看 diff）→ `POST /generate`（确认写盘），无需新造概念。

---

## 3. 目标架构

```
浏览器（web_frontend/，原生 JS SPA，无构建链）
   │  REST /api/v1/*
   ▼
FastAPI 单进程（nadt_web/main.py，uvicorn，API_PORT 默认 8000）
   ├── api/v1/*        路由层（薄：校验 + 调服务层）
   ├── services/       NadtService：项目库编排（唯一碰 .nadt 文件的地方）
   ├── auth.py         JWT（NADT_SECRET_KEY 强制 ≥32 字节；NADT_ADMIN_USER/PASSWORD 登录）
   ├── config.py       环境变量配置（API_PORT / NADT_HOST / NADT_DATA_DIR）
   └── static          同进程挂载 web_frontend/（GET / → SPA 外壳）
   ▼
核心引擎（nadt2_lib/ + nadt.py 渲染/TFTP/DHCP —— 不感知 web）
   ▼
数据目录（NADT_DATA_DIR，默认 ./data：projects/*.nadt、output/、凭据保护沿用 secrets.py）
```

桌面端（`nadt2.py`）与 v1 CLI（`nadt.py main`）保持原样，与 web 服务并行。

### 3.1 新仓库结构（本次新增）

```
nadt_web/                      # server 端（新增）
├── __init__.py
├── main.py                    # FastAPI 应用 + lifespan + 静态挂载 + 全局异常
├── auth.py                    # JWT 签发/校验（密钥长度强制）
├── config.py                  # env 配置读取
├── cli.py                     # python -m nadt_web 入口（uvicorn 启动）
├── api/v1/                    # health / auth / projects / validate / plan /
│                              #   generate / outputs / dhcp / tftp 路由
└── services/nadt_service.py   # 项目库单例：加载/缓存/保存、校验、生成、TFTP 控制
web_frontend/                  # 原生 JS SPA（新增）
├── index.html  css/style.css  js/app.js（login/projects/project-detail/generate/deploy 视图）
tests/test_web_smoke.py        # TestClient 鉴权+核心 API 全流程
requirements-web.txt  Dockerfile  docker-compose.yml  nginx.conf  .env.example
```

---

## 4. API 设计（/api/v1）

鉴权：除 `GET /api/v1/health`、`POST /api/v1/auth/login` 外全部需要
`Authorization: Bearer <jwt>`；无/坏 token 一律 401。

| 方法/路径 | 说明 |
|---|---|
| GET `/api/v1/health` | 健康检查（免鉴权），返回版本 |
| POST `/api/v1/auth/login` | `{username, password}` 换 JWT（口令来自 env，未配置则 403） |
| GET `/api/v1/auth/me` | 当前 token 信息 |
| GET `/api/v1/projects` | 项目列表（数据目录扫描） |
| POST `/api/v1/projects` | 新建项目 `{name}` |
| GET `/api/v1/projects/{id}` | 项目详情（设备/模板/变量/设置；凭据脱敏 `******`） |
| PUT `/api/v1/projects/{id}` | 更新项目（凭据只写：值缺省或 `******` 时保留旧值） |
| DELETE `/api/v1/projects/{id}` | 删除项目 |
| POST `/api/v1/projects/{id}/save` | 显式落盘 `.nadt`（每次写操作已自动保存，此端点供外部工具用） |
| POST `/api/v1/projects/{id}/validate` | 校验，返回 Issue 列表 |
| POST `/api/v1/projects/{id}/plan` | 生成预演（不落盘）：文件清单 + diff 统计 + 错误 |
| POST `/api/v1/projects/{id}/generate` | 确认写盘，返回 written/errors/manifest |
| GET `/api/v1/projects/{id}/outputs` | 最近一次生成的文件清单 |
| GET `/api/v1/projects/{id}/outputs/{name}` | 下载生成的配置文件 |
| POST `/api/v1/dhcp/snippet` | DHCP option 66/67 配置片段（tftp_ip/bootfile 参数） |
| POST `/api/v1/tftp/start` / `stop`，GET `/api/v1/tftp/status` | 内置 TFTP 服务器控制（复用 `nadt.TFTPServer`） |

**安全红线**（学 Jalur/netinspectd）：

1. `NADT_SECRET_KEY` 必须 ≥32 字节，缺失/过短拒绝启动签发（HS256，RFC 7518 §3.2）；
2. 登录口令 `NADT_ADMIN_PASSWORD` 只从环境变量读，不落盘、不进日志；
   未配置时 login 端点整体关闭（403）；
3. 凭据 write-only：GET 返回 `******`；
4. 默认绑定 `127.0.0.1`（`NADT_HOST`），docker 编排层显式注入 `0.0.0.0`；
5. TFTP 根目录限制在数据目录内，拒绝路径穿越。

---

## 5. Web 控制台页面（原生 JS，无构建链）

| 页面 | 内容 | 对应 tkinter 页面 |
|---|---|---|
| 登录 | 用户名/口令 → 存 JWT 于内存，401 时回登录页 | —（新增） |
| 项目 | 项目卡片列表、新建、删除、打开 | project.py |
| 项目详情 | 设备表格（增删改、批量填充/序列）、模板管理、变量、凭据（只写）、设置 | plan.py + project.py |
| 生成 | 校验问题列表 → plan 预演（diff 统计）→ 确认 generate → 结果/下载 | plan.py 的生成流 |
| 部署 | DHCP 片段生成（复制）、TFTP 服务器启停与日志、USB 包生成 | deploy.py |

---

## 6. exe / CLI 交付形态去留建议

- **保留**：`NADT.spec`（Windows onefile exe）与 `nadt2.py` 桌面入口不动 ——
  离线单机场景（工程师笔记本 + DPAPI 凭据保护）仍是主力交付；
- **新增**：`pip install nadt[web]` 或 docker 部署 server，适合团队共享方案库、
  远程开局；
- **不建议**：把 exe 改造成 web server（PyInstaller + uvicorn 打包体积与信号处理
  成本高于收益）；exe 用户如需 web，装 Python 跑 `python -m nadt_web` 即可；
- v1 `nadt.py` 的 GUI `main()` 保留但不再演进（tkinter import 改可选后，
  无 GUI 环境 import 不再崩溃，为 server 复用铺路）。

---

## 7. 迁移顺序（分阶段）

| 阶段 | 内容 | 状态 |
|---|---|---|
| 0 | 基线：现有 pytest 全绿 | 已验证 |
| 1 | 方案文档（本文档）入 docs/ | 本提交 |
| 2 | `nadt.py` tkinter import 可选化（最小改动） | 本分支 |
| 3 | 后端：`nadt_web/`（FastAPI + JWT + 服务层 + 路由）+ 同进程静态挂载 | 本分支 |
| 4 | 前端：`web_frontend/` 五视图控制台 | 本分支 |
| 5 | 部署：Dockerfile / docker-compose / nginx / `.env.example`；`API_PORT` 可配置 | 本分支 |
| 6 | 测试：`tests/test_web_smoke.py`；既有测试不回归；真启动冒烟 ≥2 轮 | 本分支 |
| 7 | 生产化收尾（CI 加 web 测试、部署指南）| 🔜 后续 PR |

渐进原则：每阶段独立可提交；桌面端与既有测试任何阶段不回归。

---

## 8. 测试策略

- 单元/集成：`pytest tests/`（TestClient + `tmp_path` 数据目录，不连真实设备）；
- web 冒烟：`tests/test_web_smoke.py` —— health 免鉴权、login 签发 JWT、
  核心 API 带/不带 token、凭据脱敏回归、401/403 边界；
- 新增 server/API 功能必须同提交补测试；
- 手工验证：`python -m nadt_web` 真启动 + curl 走查 health/login/plan/generate/关闭。

## 9. 风险

1. **桌面与 web 并行期的写冲突**：同一 `.nadt` 文件被两边同时编辑 —— 服务层
   对每项目加锁、写前 reload mtime 校验（阶段内先做单写入口约束：web 写时
   桌面勿开同一项目）；
2. **凭据降级**：非 Windows 上 DPAPI 不可用，`secrets.py` 降级 base64 明文 ——
   web 部署到非 Windows 时数据目录权限即凭据权限，docker 卷需限制属主；
3. **JWT 密钥**：强制 ≥32 字节 + 启动即校验，杜绝 Jalur 早期「硬编码默认密钥」问题；
4. **TFTP 暴露面**：TFTP 无鉴权（协议本身），仅允许在受控开局网段启用，
   根目录限制在数据目录内。