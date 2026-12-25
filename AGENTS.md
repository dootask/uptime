# uptime — DooTask 服务巡检与状态页插件

TanStack Start（Vite + Nitro SSR）+ React 19 + Tailwind v4 + SQLite（`better-sqlite3` WAL）单进程全栈插件，协议 v2，挂载路径 `/apps/uptime`。

## 常用命令（均在 `src/` 下执行）

- `npx tsc --noEmit` — 类型检查（`pnpm build` 不做类型检查，改完务必自查）
- `pnpm test` — Vitest 单元测试
- `pnpm build` — 构建客户端与 Nitro SSR 产物（构建后核对 `.output/public/assets/styles-*.css` 与服务端引用哈希一致）
- `pnpm generate-routes` — 增删 `src/src/routes/` 路由文件后重新生成 `routeTree.gen.ts`
- 本地镜像：`docker build -t dootask/uptime:0.1.0 -f src/Dockerfile src`

## 目录结构

- `config.yml`、`logo.svg`、`README*.md` — 顶层商店元数据
- `0.1.0/` — A 型真实版本目录（`config.yml`、`docker-compose.yml`、`nginx.conf`、`openapi.yaml`、`ai-kb/`、`CHANGELOG*.md`）
- `src/` — 全栈工程（业务代码在 `src/src/`，别名 `#/`）

## 关键约定与避坑

- **basePath 四处一致**：`vite.config.ts` 的 `base: '/apps/uptime/'`、路由 `basepath: '/apps/uptime'`、`nginx.conf`（`/apps/uptime/assets/` 剥前缀在前，`/apps/uptime/` 不剥在后）、`0.1.0/config.yml` 的 `menu_items.url`。
- **鉴权与公开接口边界**：内部 `/api/*` 必须校验 `Authorization: Bearer <dta_...>`（生产环境无令牌必返 401）；免登录接口统一走 `/api/public/*`（状态页数据、Logo 读取、Heartbeat 上报）且仅返回最小脱敏字段。
- **SSRF 防护**：探针始终拦截 `169.254.0.0/16`、`metadata.google.internal`、`100.100.100.200` 等云元数据与链路本地段（含 DNS 解析后复核）；`UPTIME_ALLOW_PRIVATE_NET` 默认 `true` 支持企业内网探活，设为 `false` 时额外屏蔽 RFC1918/回环地址。
- **品牌 Logo 安全**：仅允许 `png/jpg/jpeg/webp/gif`，严禁 `svg` 及可执行脚本文件。
- **SQLite 与构建**：连接挂在 `globalThis[Symbol.for('uptime.db.singleton')]`；`styles.css` 首行保留 `@import 'tailwindcss' source('./');`、自定义类放 `@layer components`；保留 `src/.gitignore` 与 `src/.dockerignore`；`Dockerfile` 含原生 `better-sqlite3`，保持 `FROM node:20 AS builder`。
- **UI 对齐宿主**：顶栏通透无底色无底边、最多 3 个一级 Tab、零原生 `<select>`（全部用 `AppSelect`）、无手动语言切换按钮、接入 `connectBackLayers` 返回栈与 `useAnimatedPresence` 动效。
