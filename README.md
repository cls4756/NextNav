# NextNav

自托管的个人网站导航站。单用户管理、公开可读、开箱即用。

后端基于 Go（单二进制，`go:embed` 内嵌前端）与 SQLite，前端基于 React 与 Tailwind CSS。

## 界面预览

| 前台导航（浅色） | 前台导航（深色） |
| :---: | :---: |
| ![前台导航浅色模式](docs/screenshots/home-light.png) | ![前台导航深色模式](docs/screenshots/home-dark.png) |

| 前台外观设置 | 管理端外观设置 |
| :---: | :---: |
| ![前台外观设置](docs/screenshots/home-appearance.png) | ![管理端外观设置](docs/screenshots/admin-appearance.png) |

| 管理端概览看板 | 管理端分类管理 |
| :---: | :---: |
| ![管理端概览看板](docs/screenshots/admin-dashboard.png) | ![管理端分类管理](docs/screenshots/admin-categories.png) |

| 管理端链接管理 | 管理端系统设置 |
| :---: | :---: |
| ![管理端链接管理](docs/screenshots/admin-links.png) | ![管理端系统设置](docs/screenshots/admin-settings.png) |

## 核心特性

- **两级分类导航**：支持一级与二级分类组织、折叠展开、一键打开分类下全部链接。
- **双模搜索栏**：支持站内链接即时检索与外部搜索引擎快速切换。
- **外观与布局自定义**：内置浅色/深色主题，支持卡片排列密度、侧栏宽度、内容宽度与二级分类展示形式（堆叠/标签页）实时调整。
- **链接与图标管理**：支持浏览器书签批量导入、站点元数据抓取、图标本地缓存与自定义上传、批量健康状态检测与私有链接权限控制。
- **首页排序**：登录后通过链接卡片的拖拽手柄调整同分类顺序，支持触摸拖拽与方向键微调，自动保存。
- **单二进制与 PWA**：前端静态资源内嵌于 Go 二进制，支持桌面/移动端 PWA 离线访问与快捷菜单。
- **浏览器扩展联动**：配套 Chrome / Edge / Firefox 扩展，通过 API 令牌实现工具栏搜索、右键收藏、当前页快速收录与直接读取浏览器收藏夹批量导入。

## 部署

### Docker Compose 本地构建

```bash
cp .env.example .env   # 可选，调整端口与首次启动参数
docker compose up -d --build
```

### 预构建镜像运行（GHCR）

```bash
docker run -d \
  --name nextnav \
  --restart unless-stopped \
  -p 3000:3000 \
  -v $(pwd)/data:/app/data \
  ghcr.io/hausen1012/nextnav:latest
```

镜像提供 `vX.Y.Z` 与 `X.Y` 版本标签，生产环境建议固定版本号。

数据保存在 `./data`：数据库位于 `./data/db`，上传图标位于 `./data/icons`。日志输出至 stdout，由 Docker 日志驱动收集；反向代理与 HTTPS 需在容器前置代理层配置。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8787`（容器内 `3000`） | 监听端口 |
| `DATA_DIR` | `./data` | 数据目录 |
| `ADMIN_USERNAME` | `admin` | 首次启动初始化的管理员用户名（1–32 字符） |
| `ADMIN_PASSWORD` | `admin123` | 首次启动初始化的管理员密码（至少 8 位） |
| `IMPORT_SAMPLE_DATA` | `false` | 首次启动是否导入示例数据，设为 `true` 开启 |

> `ADMIN_USERNAME` 与 `ADMIN_PASSWORD` 仅在管理员账号不存在时生效；正式部署请显式设置强密码，初始化后修改环境变量不会重置账号。

## 开发与构建

环境要求：Go 1.23+、Node 22+。首次运行会自动执行 `npm ci`。

```powershell
.\dev.ps1              # 开发模式：Go 后端 (:8787) + Vite 热更新 (:5173)
.\dev.ps1 build        # 构建并在单端口运行（前端内嵌进二进制）
.\dev.ps1 test         # 运行全部测试
```

```bash
./dev.sh               # Git Bash / macOS / Linux 等价命令
./dev.sh build
./dev.sh test
```

打开 <http://localhost:5173> 即可访问，可用环境变量覆盖 `PORT`、`WEB_PORT`、`DATA_DIR`。

> Windows 上若提示“禁止运行脚本”，执行 `powershell -ExecutionPolicy Bypass -File .\dev.ps1` 即可。

### 手动启动与 Makefile

```bash
# 后端
cd server && go run ./cmd/nextnav

# 前端（另一终端）
cd web && npm run dev

# 构建与测试
make build             # 前端构建 → 内嵌 → bin/nextnav
make test              # Go + 前端测试
```

## 浏览器扩展

`extension/` 目录包含 Chrome / Edge / Firefox 扩展源码：

```bash
cd extension
npm install
npm run dev            # 启动带热更新的调试浏览器
npm run build          # 产物输出至 .output/chrome-mv3
```

1. 打开 `chrome://extensions`，开启「开发者模式」，选择「加载已解压的扩展程序」并指向 `.output/chrome-mv3`。
2. 在管理端「设置 → 账户安全」生成 API 访问令牌，填入扩展设置页的服务地址与令牌后保存。

弹窗「导入」页可直接读取当前浏览器收藏夹，按目录或单条选择后导入指定分类。

## 文档

完整文档站：<https://hausen1012.github.io/NextNav/>

```bash
cd docs-site
npm install
npm run docs:dev       # 本地预览文档站
```

## 开源协议

[MIT](LICENSE)
