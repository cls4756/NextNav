-- 链接级跳过健康检查：1 不检测、不记录、不展示失效状态，0 正常检测。
ALTER TABLE link ADD COLUMN skip_check INTEGER NOT NULL DEFAULT 0 CHECK (skip_check IN (0, 1));
