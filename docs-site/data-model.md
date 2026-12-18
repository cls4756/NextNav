# 数据模型

数据存储在 SQLite 中，表结构由 `server/internal/store/migrations/` 下的 SQL 脚本定义，文件名数字前缀即版本号；启动时读取 `PRAGMA user_version`，按顺序执行尚未应用的脚本。结构调整一律新增迁移文件，不修改已发布的脚本。

## 当前表

### setting

站点配置键值表。

| 字段 | 说明 |
|---|---|
| `key` | 主键 |
| `value` | 配置值 |
| `updated_at` | 更新时间 |

### admin

单管理员账号表，`id` 固定为 `1`。

| 字段 | 说明 |
|---|---|
| `id` | 固定为 `1` |
| `username` | 用户名 |
| `password_hash` | 密码哈希 |
| `created_at` / `updated_at` | 创建与更新时间 |

### category

分类表，自引用实现两级分类，`parent_id` 级联删除。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `name` | 名称 |
| `description` | 描述 |
| `icon_path` | 图标路径 |
| `parent_id` | 父分类 ID |
| `sort` | 排序值 |
| `is_private` | 是否私有 |
| `created_at` / `updated_at` | 创建与更新时间 |

### link

链接主表。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `category_id` | 所属分类外键 |
| `title` / `url` / `backup_url` | 名称与主 / 备用地址 |
| `description` | 描述 |
| `icon_path` / `icon_source` / `icon_url` | 图标路径、来源与原始地址 |
| `sort` | 排序值 |
| `is_private` | 是否私有 |
| `open_in_new_tab` | 打开方式：`1` 新标签页，`0` 当前标签页，`NULL` 跟随站点全局设置 |
| `skip_check` | 是否跳过健康检查：`1` 不检测、不记录、不展示失效状态，`0` 正常检测 |
| `last_status` | 最近检测状态 |
| `last_checked_at` | 最近检测时间 |
| `http_status` / `latency_ms` / `error_type` | 最近检测的 HTTP 状态、耗时与错误类型 |
| `host` | 站点域名 |
| `created_at` / `updated_at` | 创建与更新时间 |

## 存储约定

- 图标文件按用途存放于 `icons/asset/` 与 `icons/favicon/`。
- 备份为包含数据与图标的归档，通过管理端导出与导入；导入时校验链接协议与两级分类结构，任一不合法项拒绝整份备份。
