# API 契约

所有接口以 `/api` 为前缀，返回 JSON。

## 鉴权

- 公开接口无需登录；私有内容按当前身份过滤。
- 管理接口需要管理员身份，支持两种方式：
  - `Authorization: Bearer <token>`，Token 在管理端创建；
  - Cookie 会话 `nn_session`。
- 使用 Cookie 会话的写操作同时要求 CSRF 同源检查。

## 公开接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| POST | `/api/login` | 登录 |
| POST | `/api/logout` | 登出 |
| GET | `/api/me` | 当前身份与会话信息 |
| GET | `/api/home` | 首页数据，访客自动隐藏私有内容；整站私有开启时未登录返回 401 |
| GET | `/api/settings` | 基础站点设置（外观与自定义代码见 `/api/home`） |
| GET | `/api/categories` | 分类树，访客自动隐藏私有分类 |
| GET | `/api/favicon/` | 按域名获取 favicon，受白名单策略约束 |
| GET | `/icons/` | 已上传或缓存的图标文件 |

## 管理接口

管理读取：

| 方法 | 路径 |
|---|---|
| GET | `/api/admin/categories` |
| GET | `/api/admin/links` |
| GET | `/api/admin/about` | 当前版本与更新检查结果 |
| POST | `/api/admin/about/check` | 立即检查最新发布版本 |

链接：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/links` | 新建链接 |
| POST | `/api/links/batch-create` | 批量新建链接 |
| PATCH / DELETE | `/api/links/{id}` | 修改 / 删除链接 |
| POST | `/api/links/batch-delete` | 批量删除 |
| POST | `/api/links/batch-move` | 批量移动分类 |
| POST | `/api/links/reorder` | 保存同分类链接顺序 |
| POST / DELETE | `/api/links/{id}/icon` | 设置 / 清除图标 |
| POST | `/api/meta` | 抓取链接元数据 |

`/api/links/batch-create` 接收 `categoryId` 与 `links`（每项包含 `title`、`url`），返回 `createdCount` 与 `skippedCount`；同分类下已有或重复的链接自动跳过。

`/api/links/reorder` 接收 `categoryId` 和按显示顺序排列的完整链接 `ids`，成功返回 204；重复、遗漏或跨分类 ID 返回 409，原顺序不变。

修改链接的 `iconUrl` 时，新图标链接替换原本地图标；同时指定新的 `iconPath` 时使用该本地图标。

检测：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/links/check-all` | 检测全部链接 |
| POST | `/api/links/{id}/check` | 检测单条链接，返回更新后的链接 |
| GET | `/api/check/status` | 检测任务状态 |
| GET | `/api/checks` | 检测记录 |

分类与 Token：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/categories` | 新建分类 |
| PATCH / DELETE | `/api/categories/{id}` | 修改 / 删除分类 |
| GET / POST / DELETE | `/api/tokens` | Token 管理 |

设置、备份与图标：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / PATCH | `/api/settings` | 基础站点设置 |
| GET / PATCH | `/api/settings/appearance` | 外观设置 |
| GET / PATCH | `/api/settings/fetch` | 抓取设置 |
| GET / PATCH | `/api/settings/security` | 安全设置 |
| POST / DELETE | `/api/settings/logo` | 上传 / 删除 Logo |
| POST | `/api/settings/account` | 修改管理员账号 |
| GET | `/api/backup/export` | 导出备份 |
| POST | `/api/backup/import` | 导入备份 |
| GET | `/api/admin/icons` | 图标列表 |
| GET | `/api/admin/icons/preview` | 图标预览 |
| DELETE | `/api/icons` | 删除图标 |
| POST | `/api/icons/purge` | 清理未使用图标 |
| POST | `/api/icons/favicon-cache/purge` | 清理 favicon 缓存 |

未匹配的 `/api/*` 返回 JSON 404；非 `/api` 请求由后端回退到前端入口文件，以支持前端路由。
