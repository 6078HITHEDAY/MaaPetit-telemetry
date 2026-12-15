# MaaPetit Telemetry v3 后端服务

> **注意**：本后端服务尚处于快速重构期，生产高并发边界仍建议结合真实数据库持续压测。

基于 FastAPI + SQLAlchemy 2.0（异步）+ Alembic + PostgreSQL 16（兼容 SQLite 测试）：

- **认证与权限**：GitHub OAuth 2.0（支持中继代理与多 IP 故障转移）与显式 4 级 RBAC（`L1 contributor` / `L2 core` / `L3 maintainer` / `Owner`）。
- **遥测与诊断**：增量 JSONL 遥测入库、匿名客户端哈希、正式版过滤、GlitchTip 脱敏代理、反馈看板桥接与诊断包检索。
- **数据整理与协同标注**：采样去重聚类与清洗导出（ZIP/CSV）、数据集批量 Split 整理与自动划分、并发独占锁（180s 租约 + 会话级隔离）、`base_version` 乐观锁防覆盖、YOLO 框与 Seg 多边形（自动栅格化版本化 PNG 掩码）、多格式导出（标准包 / YOLO-Seg / COCO JSON / 仅标注）与正式快照。
- **远程 Streamable HTTP MCP（`/mcp`，JSON-RPC 2.0）**：支持 5 组细粒度 Scope（`telemetry:read`、`diagnostics:read`、`dataset:read`、`curation:write`、`labeling:write`）、Token 有效期与暂停/轮换、限定数据集白名单以及 Owner 全局 AI 写入熔断开关。

## 常用命令

```bash
cd backend
uv sync --python 3.12 --extra dev
```

### 运行 PostgreSQL + 后端

```bash
# 在仓库根目录启动 PostgreSQL 16（并可通过 docker compose up -d --build 启动内置前端的后端）
docker compose up -d postgres
uv run --python 3.12 alembic upgrade head
uv run --python 3.12 uvicorn app.main:app --host 127.0.0.1 --port 19426 --reload
```

### 从旧版 v2 迁移数据

```bash
uv run --python 3.12 python -m scripts.migrate_legacy --config ../config.json
```

### 运行测试

```bash
uv run --python 3.12 pytest -v
```

### 接口文档

服务启动后可访问 `/docs`（Swagger UI）或 `/redoc`。
