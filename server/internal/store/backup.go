package store

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
)

type BackupCategory struct {
	ID          int64   `json:"id"`
	Name        string  `json:"name"`
	IconPath    *string `json:"iconPath,omitempty"`
	ParentID    *int64  `json:"parentId,omitempty"`
	Sort        int64   `json:"sort"`
	IsPrivate   bool    `json:"isPrivate"`
	Description *string `json:"description,omitempty"`
}

type BackupLink struct {
	ID           int64   `json:"id"`
	CategoryID   int64   `json:"categoryId"`
	Title        string  `json:"title"`
	URL          string  `json:"url"`
	BackupURL    *string `json:"backupUrl,omitempty"`
	Description  *string `json:"description,omitempty"`
	IconPath     *string `json:"iconPath,omitempty"`
	IconSource   *string `json:"iconSource,omitempty"`
	IconURL      *string `json:"iconUrl,omitempty"`
	Sort         int64   `json:"sort"`
	IsPrivate    bool    `json:"isPrivate"`
	OpenInNewTab *bool   `json:"openInNewTab,omitempty"`
	SkipCheck    bool    `json:"skipCheck,omitempty"`
}

type BackupData struct {
	Version    int               `json:"version"`
	ExportedAt int64             `json:"exportedAt"`
	Settings   map[string]string `json:"settings"`
	Categories []BackupCategory  `json:"categories"`
	Links      []BackupLink      `json:"links"`
}

type ImportResult struct {
	ImportedCategories int `json:"importedCategories"`
	ImportedLinks      int `json:"importedLinks"`
}

// backupExcludedSettingKeys 列出不进入备份的敏感配置：API Token 属机器凭据，导出即泄露。
var backupExcludedSettingKeys = map[string]struct{}{
	"api.token": {},
}

// isBackupExcludedSetting 判断该项配置是否允许随备份导出或导入。
func isBackupExcludedSetting(key string) bool {
	if strings.HasPrefix(key, "secret.") {
		return true
	}
	_, excluded := backupExcludedSettingKeys[key]
	return excluded
}

// ExportData exports settings (excluding secrets), categories, and links.
func (s *Store) ExportData() (*BackupData, error) {
	data := &BackupData{
		Version:    1,
		ExportedAt: time.Now().UnixMilli(),
		Settings:   make(map[string]string),
		Categories: make([]BackupCategory, 0),
		Links:      make([]BackupLink, 0),
	}

	// 1. Settings（跳过 secret.* 与机器凭据）
	rows, err := s.DB.Query(`SELECT key, value FROM setting`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			rows.Close()
			return nil, err
		}
		if isBackupExcludedSetting(k) {
			continue
		}
		data.Settings[k] = v
	}
	rows.Close()

	// 2. Categories ordered by parent_id IS NOT NULL, sort ASC, id ASC
	cats, err := s.ListCategories()
	if err != nil {
		return nil, err
	}
	for _, c := range cats {
		data.Categories = append(data.Categories, BackupCategory{
			ID:          c.ID,
			Name:        c.Name,
			IconPath:    c.IconPath,
			ParentID:    c.ParentID,
			Sort:        c.Sort,
			IsPrivate:   c.IsPrivate,
			Description: c.Description,
		})
	}

	// 3. Links
	links, err := s.ListLinks(true)
	if err != nil {
		return nil, err
	}
	for _, l := range links {
		data.Links = append(data.Links, BackupLink{
			ID:           l.ID,
			CategoryID:   l.CategoryID,
			Title:        l.Title,
			URL:          l.URL,
			BackupURL:    l.BackupURL,
			Description:  l.Description,
			IconPath:     l.IconPath,
			IconSource:   l.IconSource,
			IconURL:      l.IconURL,
			Sort:         l.Sort,
			IsPrivate:    l.IsPrivate,
			OpenInNewTab: l.OpenInNewTab,
			SkipCheck:    l.SkipCheck,
		})
	}

	return data, nil
}

// backupLinkIcons 校验备份中的图标引用：只接受 icons/asset/ 下的安全相对路径，
// 避免导入文件注入任意磁盘路径。跨机器恢复时图标文件可能尚未就位，这里不校验文件存在。
func backupLinkIcons(l BackupLink) (iconPath, iconSource, iconURL *string) {
	if l.IconPath != nil {
		if p := strings.TrimSpace(*l.IconPath); p != "" &&
			!strings.Contains(p, "..") && strings.HasPrefix(p, "icons/asset/") {
			iconPath = &p
		}
	}
	if l.IconSource != nil {
		if src := strings.TrimSpace(*l.IconSource); src == "upload" || src == "fetched" {
			iconSource = &src
		}
	}
	if l.IconURL != nil {
		if u := strings.TrimSpace(*l.IconURL); u != "" {
			iconURL = &u
		}
	}
	return
}

// ErrInvalidBackup 表示备份内容不满足导入约束，Error() 返回面向用户的中文说明。
var ErrInvalidBackup = errors.New("invalid backup")

type backupValidationError struct{ msg string }

func (e *backupValidationError) Error() string { return e.msg }

func (e *backupValidationError) Is(target error) bool { return target == ErrInvalidBackup }

func invalidBackup(format string, args ...any) error {
	return &backupValidationError{msg: fmt.Sprintf(format, args...)}
}

// validBackupURL 只接受带主机名的 http/https 地址，避免导入 javascript: 等协议。
func validBackupURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	return scheme == "http" || scheme == "https"
}

// validateBackup 在写入前校验分类层级与链接地址，任何不合法项都拒绝整份备份。
func validateBackup(data *BackupData) error {
	categoryIDs := make(map[int64]struct{}, len(data.Categories))
	rootIDs := make(map[int64]struct{}, len(data.Categories))
	children := make([]BackupCategory, 0, len(data.Categories))
	for _, c := range data.Categories {
		if c.ID <= 0 {
			return invalidBackup("分类「%s」缺少有效 ID", c.Name)
		}
		if _, dup := categoryIDs[c.ID]; dup {
			return invalidBackup("备份中存在重复的分类 ID %d", c.ID)
		}
		categoryIDs[c.ID] = struct{}{}
		if c.ParentID == nil || *c.ParentID == 0 {
			rootIDs[c.ID] = struct{}{}
			continue
		}
		children = append(children, c)
	}

	for _, c := range children {
		if _, ok := rootIDs[*c.ParentID]; !ok {
			return invalidBackup("分类「%s」的父级分类不在备份中，且只支持两级分类", c.Name)
		}
	}

	for _, l := range data.Links {
		if _, ok := categoryIDs[l.CategoryID]; !ok {
			return invalidBackup("链接「%s」所属的分类不在备份中", l.Title)
		}
		if !validBackupURL(l.URL) {
			return invalidBackup("链接「%s」的地址必须以 http:// 或 https:// 开头", l.Title)
		}
		if l.BackupURL != nil {
			if v := strings.TrimSpace(*l.BackupURL); v != "" && !validBackupURL(v) {
				return invalidBackup("链接「%s」的备用地址必须以 http:// 或 https:// 开头", l.Title)
			}
		}
	}
	return nil
}

// ImportData imports backup data using either "merge" or "overwrite" mode.
func (s *Store) ImportData(data *BackupData, mode string) (*ImportResult, error) {
	if err := validateBackup(data); err != nil {
		return nil, err
	}

	tx, err := s.DB.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	now := time.Now().UnixMilli()
	res := &ImportResult{}

	if mode == "overwrite" {
		if _, err := tx.Exec(`DELETE FROM link`); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(`DELETE FROM category`); err != nil {
			return nil, err
		}
	}

	// 1. Update settings（跳过 secret.* 与机器凭据）
	for k, v := range data.Settings {
		if isBackupExcludedSetting(k) {
			continue
		}
		if _, err := tx.Exec(
			`INSERT INTO setting(key, value, updated_at) VALUES(?, ?, ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
			k, v, now,
		); err != nil {
			return nil, err
		}
	}

	// 2. Import categories: parent categories first, then child categories
	oldToNewCatID := make(map[int64]int64)

	var rootCats []BackupCategory
	var childCats []BackupCategory
	for _, c := range data.Categories {
		if c.ParentID == nil || *c.ParentID == 0 {
			rootCats = append(rootCats, c)
		} else {
			childCats = append(childCats, c)
		}
	}

	importCategory := func(c BackupCategory, parentID *int64) (int64, error) {
		priv := 0
		if c.IsPrivate {
			priv = 1
		}
		if mode == "merge" {
			var existingID int64
			var err error
			if parentID == nil {
				err = tx.QueryRow(`SELECT id FROM category WHERE parent_id IS NULL AND name = ?`, c.Name).Scan(&existingID)
			} else {
				err = tx.QueryRow(`SELECT id FROM category WHERE parent_id = ? AND name = ?`, *parentID, c.Name).Scan(&existingID)
			}
			if err == nil && existingID > 0 {
				return existingID, nil
			}
		}

		insertRes, err := tx.Exec(
			`INSERT INTO category(name, icon_path, parent_id, sort, is_private, description, created_at, updated_at)
			 VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
			c.Name, nullableString(c.IconPath), parentID, c.Sort, priv, nullableString(c.Description), now, now,
		)
		if err != nil {
			return 0, err
		}
		newID, _ := insertRes.LastInsertId()
		res.ImportedCategories++
		return newID, nil
	}

	for _, c := range rootCats {
		newID, err := importCategory(c, nil)
		if err != nil {
			return nil, err
		}
		oldToNewCatID[c.ID] = newID
	}

	for _, c := range childCats {
		var parentID *int64
		if mappedParent, ok := oldToNewCatID[*c.ParentID]; ok {
			parentID = &mappedParent
		}
		newID, err := importCategory(c, parentID)
		if err != nil {
			return nil, err
		}
		oldToNewCatID[c.ID] = newID
	}

	// 3. Import links
	for _, l := range data.Links {
		mappedCatID := oldToNewCatID[l.CategoryID]
		linkURL := strings.TrimSpace(l.URL)
		var backupURL *string
		if l.BackupURL != nil {
			if v := strings.TrimSpace(*l.BackupURL); v != "" {
				backupURL = &v
			}
		}

		if mode == "merge" {
			var cnt int64
			_ = tx.QueryRow(`SELECT COUNT(*) FROM link WHERE category_id = ? AND url = ?`, mappedCatID, linkURL).Scan(&cnt)
			if cnt > 0 {
				continue
			}
		}

		priv := 0
		if l.IsPrivate {
			priv = 1
		}
		host := sampleHost(linkURL)
		iconPath, iconSource, iconURL := backupLinkIcons(l)

		if _, err := tx.Exec(
			`INSERT INTO link(category_id, title, url, backup_url, description, icon_path, icon_source, icon_url,
			                  sort, is_private, open_in_new_tab, skip_check, last_status, host, created_at, updated_at)
			 VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?)`,
			mappedCatID, l.Title, linkURL, nullableString(backupURL), nullableString(l.Description),
			nullableString(iconPath), nullableString(iconSource), nullableString(iconURL),
			l.Sort, priv, nullableBool(l.OpenInNewTab), boolToInt(l.SkipCheck), host, now, now,
		); err != nil {
			if strings.Contains(err.Error(), "UNIQUE constraint failed") {
				continue
			}
			return nil, err
		}
		res.ImportedLinks++
	}

	return res, tx.Commit()
}
