"""NADT Web API — 前后端分离的 server 端（FastAPI 单进程）。

核心引擎（nadt2_lib/ 与 nadt.py 的渲染/TFTP/DHCP）保持为库，不感知 web；
本包只做：REST API（/api/v1/*）、JWT 鉴权、项目库编排、同进程静态控制台挂载。
"""

__version__ = "2.1.0"
