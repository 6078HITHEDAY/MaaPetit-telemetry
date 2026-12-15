# MaaPetit Telemetry v3（重构开发版）

面向 [MaaPetit](https://github.com/architect9331/MaaPetit) 开发者的全栈遥测平台、异常与玩家反馈诊断台、视觉采样清洗与多人协同打标工作台，以及支持 AI 预标注/清洗协作的远程 Streamable HTTP MCP 服务端。

> [!WARNING]
> **重要声明：当前分支（`rewrite/v3`）处于密集重构与早期开发阶段，存在大量尚未修复的 Bug 与未充分验证的边界情况，请勿直接用于生产环境！**
>
> 目前已知的未完善项与潜在缺陷包括但不限于：
> 1. **数据库与并发验证**：自动化测试默认使用内存/本地 SQLite；PostgreSQL 16 下的高并发行锁竞争（`FOR UPDATE` / `SKIP LOCKED`）可通过设置 `TEST_DATABASE_URL` 运行并发测试，但大规模生产压测仍待持续补充。
> 2. **外部服务边界异常待完善**：GitHub OAuth 2.0 已支持 Relay 代理与多 IP 故障转移；GlitchTip 堆栈与日志抓取、玩家反馈系统桥接等在网络超时、令牌过期、上游限流及异常响应格式下的容错与降级处理仍在持续完善。
> 3. **打标工作台复杂场景 Bug 风险**：YOLO 目标框与 Seg 分割多边形在大尺寸/高分屏图像、密集目标叠层、频繁缩放平移、撤销重做边界、多标签页抢锁/切换与 409 版本冲突合并后，仍可能存在交互细节、光标状态或数据同步缺陷。
> 4. **数据整理与大包导出性能待优化**：ZIP 打包已移入线程池执行并改为流式哈希，大数据集下仍建议关注磁盘 I/O 与临时空间占用。
> 5. **MCP 细粒度权限与客户端实测仍在调整**：5 组细粒度 Scope、数据集白名单与全局 AI 写入熔断开关刚完成重构，与 Cursor、Claude Code、Codex 等不同客户端的真实流式联调细节及错误提示仍需持续修复。
> 6. **移动端状态**：前端界面主要面向桌面宽屏设计，移动端布局与触控交互尚不完善。

---

## 核心功能概览

- **现代前后端架构（`backend/` + `frontend/`）**：
  - **后端**：FastAPI + SQLAlchemy 2.0（异步）+ Alembic + PostgreSQL 16（支持 SQLite 本地测试）。
  - **前端**：React 19 + TypeScript + Vite + ECharts，遵循极简明快视觉规范（见 [DESIGN.md](file:///home/myxcat/project/Petit/MaaPetit-telemetry/DESIGN.md)）。
- **遥测与诊断平台**：
  - 官方正式版筛选与增量 JSONL 入库，隔离本地开发版本噪声；匿名客户端哈希保护隐私。
  - **健康总览 / 功能表现 / 双版本对比 / 环境画像**：多维运行次数、有效成功率、P50 耗时与版本回归矩阵。
  - **异常、日志与反馈看板**：整合脱敏后的 GlitchTip 问题列表与堆栈详情、结构化日志检索、近期失败事件流、L3+ 诊断压缩包在线查看与玩家反馈协同分诊。
- **统一数据中心（`/datasets` & `/datasets/:id/organize`）**：
  - **采样清洗与去重（`/datasets?tab=curation`）**：SHA-256 精确去重与 pHash 视觉相似聚类，键盘速审（保留 `K` / 丢弃 `D` / 隔离 `X`），支持将保留样本晋升至 YOLO 或分割数据集。
  - **样本整理（`/datasets/:id/organize`）**：按 Split 与标注状态筛选，支持按比例（如 `80/15/5`）与种子自动划分 `train / val / test`、批量调整 Split、批量审核与移出数据集。
  - **多格式导出与版本快照（`/datasets?tab=exports`）**：YOLO 与 Seg 统一支持 **标准训练包**（`data.yaml` + 原图 + txt/PNG 掩码）、**YOLO / YOLO-Seg 文本格式**、**COCO JSON（`instances_{split}.json`）** 与 **仅标注轻量包**，支持即时流式下载或发布带 SHA-256 校验码的版本快照，并支持原始视觉样本包（ZIP / CSV）导出。
- **并发安全型 LabelImg 风格打标工作台（`/datasets/:id/label`）**：
  - 同时统一支持 YOLO 矩形框（拖拽 / 两点画框 + 8 点缩放 + 十字准星）与 Seg 语义分割多边形（顶点编辑 + 磁吸闭合 + 服务端自动栅格化版本化 PNG 掩码）。
  - 支持标签切换/新增、快捷键操作（`W/E/A/D/N/Space/Ctrl+S/1-9`）、切图及离开页面自动保存、版本历史回滚。
  - **多人并发保护**：打开图片即自动抢锁（180 秒租约 + 60 秒心跳 + 离开即时释放）、同账号多标签页会话隔离（支持即时接管）、`base_version` 乐观锁防覆盖（409 版本冲突弹窗支持「采用最新版本 / 智能合并保存 / 以我的版本覆盖」）及「`领空闲图 (N)`」原子派单。
- **远程 Streamable HTTP MCP 接入（`/mcp`）**：
  - 个人 `/mcp` 独立页面：自定义 Token 名称、有效期（TTL）、5 组细粒度 Scope、限定数据集白名单，支持暂停/恢复、轮换密钥、多客户端配置模板生成与个人调用审计查看。
  - AI 安全护栏：AI 通过 MCP 提交的标注仅允许进入 `in_review` 或 `ai_draft`，绝不直接审批通过，且受人工标注保护（不可直接覆盖已由人工审核/待审的条目）及 Owner 全局写入熔断开关管控。

---

## 账号权限矩阵与 MCP Scopes

### 4 级账号权限（GitHub OAuth + 显式白名单）

| 等级 | 标识 | 可访问模块与权限 |
| --- | --- | --- |
| 贡献者 | `L1` | 遥测总览、功能健康、环境画像、基础遥测 MCP 工具、提交提权申请 |
| 核心协作者 | `L2` | + 双版本 Diff 对比、核心专项面板、脱敏 GlitchTip 异常与日志、只读反馈看板 |
| 视觉维护者 | `L3` | + 脱敏样本清洗与去重、统一数据中心、YOLO/Seg 在线打标与审核、多格式导出、诊断包查看、AI 清洗/预标注 MCP |
| 所有者 | `Owner` | + 统一系统管理台（成员与权限白名单、提权审批、全站 MCP Token 管控与全局写入熔断开关、数据同步与系统健康、强制解锁与隔离区清理、安全审计导出） |

### MCP 5 组细粒度 Scope

| Scope | 中文名称 | 最低账号等级 | 涵盖工具与职责 |
| --- | --- | --- | --- |
| `telemetry:read` | 遥测查询 | `L1+` | `platform_whoami`、`platform_request_access`、`telemetry_query` |
| `diagnostics:read` | 诊断与反馈 | `L2+` | `diagnostics_inspect`（异常、日志、反馈及 L3+ 诊断包） |
| `dataset:read` | 数据集与样本只读 | `L3+` | `dataset_overview`、`dataset_export_url`、`curation_next_batch`、`labeling_next_batch` |
| `curation:write` | AI 清洗与入库 | `L3+` | `curation_triage`、`dataset_promote_samples` |
| `labeling:write` | AI 预标注与锁图 | `L3+` | `labeling_lock`、`labeling_submit` |

---

## 目录结构

```text
backend/                 # v3 新版后端 (FastAPI + SQLAlchemy 2.0 + Alembic + PostgreSQL 16)
  alembic/               # 数据库迁移脚本 (0001 ~ 0005)
  app/
    api/                 # REST 路由 (auth, admin, telemetry, diagnostics, curation, datasets, mcp_routes)
    core/                # 配置、RBAC 权限模型、安全与加密工具
    db/                  # 异步 ORM 模型与数据库会话
    mcp/                 # MCP 工具定义 (tools.py) 与 JSON-RPC 2.0 分发器 (handler.py)
    services/            # 业务逻辑与图像处理
  scripts/               # 旧版数据迁移与演示数据脚本
  tests/                 # pytest 异步自动化测试套件
frontend/                # v3 新版前端 (React 19 + TypeScript + Vite + ECharts)
  src/
    api/                 # 类型定义与请求封装
    components/          # 通用壳层、导航、表格、弹窗、选择器等组件
    features/            # 业务页面 (auth, telemetry, diagnostics, curation, labeling, mcp, admin)
docker-compose.yml       # PostgreSQL 16 + 后端（内置前端静态构建产物）编排
DESIGN.md                # v3 前端设计规范
```

---

## 本地开发快速开始

### 1. 启动数据库并安装后端依赖

```bash
# 启动 PostgreSQL 16（也可使用本地 SQLite 配置）
docker compose up -d postgres

cd backend
uv sync --python 3.12 --extra dev
```

复制并修改配置文件（参考 [config.example.json](file:///home/myxcat/project/Petit/MaaPetit-telemetry/backend/config.example.json) 与 [backend/.env.example](file:///home/myxcat/project/Petit/MaaPetit-telemetry/backend/.env.example)）：

```bash
cp config.example.json config.json
# 若本地免 OAuth 联调，可在测试 config.json 中配置 dev_bypass_login（切勿用于公网环境）
```

执行数据库迁移与测试：

```bash
cd backend
uv run --python 3.12 alembic upgrade head
uv run --python 3.12 pytest -v
```

启动后端 API 服务（默认 `http://127.0.0.1:19426`）：

```bash
cd backend
uv run --python 3.12 uvicorn app.main:app --host 127.0.0.1 --port 19426 --reload
```

### 2. 安装并启动前端开发服务

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm run dev -- --host 127.0.0.1 --port 5178
```

生产构建检查：

```bash
cd frontend
pnpm run build
```

---

## Docker Compose 一键部署

`backend/Dockerfile` 会先构建 `frontend/`（`pnpm run build`），再把 `frontend/dist` 复制到镜像内 `/app/static`；`docker-compose.yml` 通过 `MP_STATIC_DIR=/app/static` 让 FastAPI 直接托管前端静态资源与 SPA 路由。

```bash
cat > .env <<'EOF'
POSTGRES_PASSWORD=<your-db-password>
MP_SESSION_SECRET=<your-session-secret>
EOF
docker compose up -d --build
```

启动后访问 `http://127.0.0.1:19426/`（前端）与 `http://127.0.0.1:19426/health`。如需覆盖 OAuth 等配置，可通过 `CONFIG_PATH` 挂载自定义 `config.json`。

### PostgreSQL 16 并发测试（可选）

设置 `TEST_DATABASE_URL` 后，pytest 会针对真实 PostgreSQL 运行并发锁竞争测试（`FOR UPDATE` / `SKIP LOCKED`）：

```bash
cd backend
TEST_DATABASE_URL='postgresql+asyncpg://maapetit:<password>@127.0.0.1:5432/maapetit_telemetry_test' \
  uv run --python 3.12 pytest -v
```

---

## AI MCP 客户端接入示例

登录平台后点击顶部导航栏 **MCP** 进入 `/mcp` 页面，选择所需 Scope、有效期与限定数据集并签发个人 Token（`mpt_...`）。

**通用 JSON（Cursor / Antigravity / Codex 等）：**

```json
{
  "mcpServers": {
    "maapetit-telemetry": {
      "url": "https://<YOUR_DOMAIN>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_MPT_TOKEN>"
      }
    }
  }
}
```

**Claude Code CLI：**

```bash
claude mcp add --transport http maapetit-telemetry "https://<YOUR_DOMAIN>/mcp" \
  --header "Authorization: Bearer <YOUR_MPT_TOKEN>"
```

---

## 开源协议

本项目遵循 [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)。
