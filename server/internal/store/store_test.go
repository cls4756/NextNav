package store

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestOpenAppliesSchemaIdempotently(t *testing.T) {
	dir := t.TempDir()
	for i := 0; i < 2; i++ {
		st, err := Open(dir)
		if err != nil {
			t.Fatalf("open store #%d: %v", i+1, err)
		}
		if err := st.Close(); err != nil {
			t.Fatalf("close store #%d: %v", i+1, err)
		}
	}

	st, err := Open(dir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer st.Close()

	for _, table := range []string{"setting", "admin", "category", "link"} {
		var n int
		if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&n); err != nil {
			t.Fatalf("query table %s: %v", table, err)
		}
		if n != 1 {
			t.Fatalf("table %s missing", table)
		}
	}
	for _, column := range []string{"description", "icon_url", "http_status", "latency_ms", "error_type", "host", "open_in_new_tab"} {
		var n int
		if err := st.DB.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('link') WHERE name = ?`, column).Scan(&n); err != nil {
			t.Fatalf("query link column %s: %v", column, err)
		}
		if n != 1 {
			t.Fatalf("link column %s missing", column)
		}
	}
	var legacy int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('api_token', 'link_check', 'favicon_cache')`).Scan(&legacy); err != nil {
		t.Fatalf("query legacy tables: %v", err)
	}
	if legacy != 0 {
		t.Fatalf("legacy tables still exist: %d", legacy)
	}

	migrations, err := loadMigrations()
	if err != nil {
		t.Fatalf("load migrations: %v", err)
	}
	var version int
	if err := st.DB.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		t.Fatalf("read user_version: %v", err)
	}
	if want := migrations[len(migrations)-1].version; version != want {
		t.Fatalf("user_version = %d, want %d", version, want)
	}
}

func TestMigrateAlreadyPatchedDatabase(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	// 模拟历史库：未记录版本号，但列已由旧版补列逻辑添加。
	if _, err := st.DB.Exec(`PRAGMA user_version = 0`); err != nil {
		t.Fatalf("reset user_version: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	st, err = Open(dir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer st.Close()

	var version int
	if err := st.DB.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		t.Fatalf("read user_version: %v", err)
	}
	if version == 0 {
		t.Fatal("迁移未推进 user_version")
	}
	var n int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('link') WHERE name = 'open_in_new_tab'`).Scan(&n); err != nil {
		t.Fatalf("query link column: %v", err)
	}
	if n != 1 {
		t.Fatalf("open_in_new_tab 列数量 = %d，期望 1", n)
	}
}

func TestBackupRoundTripPreservesLinkIcons(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	catID, err := st.CreateCategory(&Category{Name: "c", Sort: 10})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}
	iconPath := "icons/asset/ab/cd/0000000000000000.png"
	iconSource := "upload"
	iconURL := "https://cdn.test/icon.png"
	openInNewTab := false
	if _, err := st.CreateLink(&Link{
		CategoryID:   catID,
		Title:        "L",
		URL:          "https://a.test",
		IconPath:     &iconPath,
		IconSource:   &iconSource,
		IconURL:      &iconURL,
		Sort:         10,
		Host:         "a.test",
		OpenInNewTab: &openInNewTab,
		SkipCheck:    true,
	}); err != nil {
		t.Fatalf("create link: %v", err)
	}

	data, err := st.ExportData()
	if err != nil {
		t.Fatalf("export: %v", err)
	}
	if len(data.Links) != 1 {
		t.Fatalf("exported links = %d, want 1", len(data.Links))
	}
	exported := data.Links[0]
	if exported.IconPath == nil || *exported.IconPath != iconPath ||
		exported.IconSource == nil || *exported.IconSource != iconSource ||
		exported.IconURL == nil || *exported.IconURL != iconURL {
		t.Fatalf("export lost link icons: %+v", exported)
	}
	if exported.OpenInNewTab == nil || *exported.OpenInNewTab {
		t.Fatalf("export lost openInNewTab: %#v", exported.OpenInNewTab)
	}
	if !exported.SkipCheck {
		t.Fatalf("export lost skipCheck")
	}

	if _, err := st.DB.Exec(`DELETE FROM link`); err != nil {
		t.Fatalf("clear links: %v", err)
	}
	if _, err := st.DB.Exec(`DELETE FROM category`); err != nil {
		t.Fatalf("clear categories: %v", err)
	}
	if _, err := st.ImportData(data, "overwrite"); err != nil {
		t.Fatalf("import: %v", err)
	}
	links, err := st.ListLinks(true)
	if err != nil || len(links) != 1 {
		t.Fatalf("list restored links: len=%d err=%v", len(links), err)
	}
	restored := links[0]
	if restored.IconPath == nil || *restored.IconPath != iconPath ||
		restored.IconSource == nil || *restored.IconSource != iconSource ||
		restored.IconURL == nil || *restored.IconURL != iconURL {
		t.Fatalf("import lost link icons: path=%v source=%v url=%v", restored.IconPath, restored.IconSource, restored.IconURL)
	}
	if restored.OpenInNewTab == nil || *restored.OpenInNewTab {
		t.Fatalf("import lost openInNewTab: %#v", restored.OpenInNewTab)
	}
	if !restored.SkipCheck {
		t.Fatalf("import lost skipCheck")
	}
}

func TestBackupImportRejectsUnsafeIconPath(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	unsafe := "icons/asset/../../etc/passwd"
	data := &BackupData{
		Categories: []BackupCategory{{ID: 1, Name: "c"}},
		Links: []BackupLink{{
			CategoryID: 1,
			Title:      "L",
			URL:        "https://a.test",
			IconPath:   &unsafe,
			IconSource: strPtr("upload"),
		}},
	}
	if _, err := st.ImportData(data, "overwrite"); err != nil {
		t.Fatalf("import: %v", err)
	}
	links, err := st.ListLinks(true)
	if err != nil || len(links) != 1 {
		t.Fatalf("list restored links: len=%d err=%v", len(links), err)
	}
	if links[0].IconPath != nil {
		t.Fatalf("unsafe icon path was imported: %q", *links[0].IconPath)
	}
}

// API Token 属机器凭据：既不随备份导出，也不能被导入文件覆盖。
func TestBackupExcludesAPIToken(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	if err := st.SetSetting("api.token", "secret-token"); err != nil {
		t.Fatalf("set token: %v", err)
	}
	if err := st.SetSetting("site.title", "NextNav"); err != nil {
		t.Fatalf("set site title: %v", err)
	}

	data, err := st.ExportData()
	if err != nil {
		t.Fatalf("export: %v", err)
	}
	if _, ok := data.Settings["api.token"]; ok {
		t.Fatal("api token must not be exported")
	}
	if data.Settings["site.title"] != "NextNav" {
		t.Fatalf("regular setting missing from export: %+v", data.Settings)
	}

	if _, err := st.ImportData(&BackupData{Settings: map[string]string{
		"api.token":  "attacker-token",
		"site.title": "Imported",
	}}, "merge"); err != nil {
		t.Fatalf("import: %v", err)
	}
	if got := st.GetSetting("api.token", ""); got != "secret-token" {
		t.Fatalf("api token overwritten by import: %q", got)
	}
	if got := st.GetSetting("site.title", ""); got != "Imported" {
		t.Fatalf("regular setting not imported: %q", got)
	}
}

func TestOpenKeepsDBUnderDataDbDir(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	if _, err := os.Stat(filepath.Join(dir, "db", "nextnav.db")); err != nil {
		t.Fatalf("db file not in data/db: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "nextnav.db")); !os.IsNotExist(err) {
		t.Fatalf("db file should not stay in data root, stat err = %v", err)
	}
}

func TestMoveLegacyDBMovesSidecars(t *testing.T) {
	dir := t.TempDir()
	dbDir := filepath.Join(dir, "db")
	if err := os.MkdirAll(dbDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"nextnav.db", "nextnav.db-wal", "nextnav.db-shm"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	if err := moveLegacyDB(dir, filepath.Join(dbDir, "nextnav.db")); err != nil {
		t.Fatalf("move legacy db: %v", err)
	}
	for _, name := range []string{"nextnav.db", "nextnav.db-wal", "nextnav.db-shm"} {
		data, err := os.ReadFile(filepath.Join(dbDir, name))
		if err != nil {
			t.Fatalf("read moved %s: %v", name, err)
		}
		if string(data) != name {
			t.Fatalf("moved %s content = %q", name, data)
		}
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Fatalf("legacy %s still in data root, stat err = %v", name, err)
		}
	}
}

func strPtr(s string) *string { return &s }

func int64Ptr(v int64) *int64 { return &v }

// 备份内容不满足导入约束时整份拒绝，避免静默丢弃链接或改写分类层级。
func TestBackupImportRejectsInvalidData(t *testing.T) {
	cases := []struct {
		name string
		data *BackupData
	}{
		{
			name: "链接地址使用非 http 协议",
			data: &BackupData{
				Categories: []BackupCategory{{ID: 1, Name: "c"}},
				Links:      []BackupLink{{CategoryID: 1, Title: "XSS", URL: "javascript:alert(1)"}},
			},
		},
		{
			name: "备用地址使用非 http 协议",
			data: &BackupData{
				Categories: []BackupCategory{{ID: 1, Name: "c"}},
				Links: []BackupLink{{
					CategoryID: 1,
					Title:      "L",
					URL:        "https://a.test",
					BackupURL:  strPtr("data:text/html,<script>alert(1)</script>"),
				}},
			},
		},
		{
			name: "二级分类父级缺失",
			data: &BackupData{
				Categories: []BackupCategory{{ID: 1, Name: "子", ParentID: int64Ptr(9)}},
			},
		},
		{
			name: "链接指向不存在的分类",
			data: &BackupData{
				Categories: []BackupCategory{{ID: 1, Name: "c"}},
				Links:      []BackupLink{{CategoryID: 2, Title: "L", URL: "https://a.test"}},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Open(t.TempDir())
			if err != nil {
				t.Fatalf("open store: %v", err)
			}
			defer st.Close()

			if _, err := st.ImportData(tc.data, "overwrite"); !errors.Is(err, ErrInvalidBackup) {
				t.Fatalf("err = %v, want ErrInvalidBackup", err)
			}
			if links, err := st.ListLinks(true); err != nil || len(links) != 0 {
				t.Fatalf("非法备份不应写入数据: links=%d err=%v", len(links), err)
			}
		})
	}
}

// 合法的两级分类备份仍可正常导入。
func TestBackupImportAcceptsTwoLevelTree(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	data := &BackupData{
		Categories: []BackupCategory{
			{ID: 1, Name: "父"},
			{ID: 2, Name: "子", ParentID: int64Ptr(1)},
		},
		Links: []BackupLink{{CategoryID: 2, Title: "L", URL: "https://a.test"}},
	}
	res, err := st.ImportData(data, "merge")
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if res.ImportedCategories != 2 || res.ImportedLinks != 1 {
		t.Fatalf("import result = %+v, want 2 categories and 1 link", res)
	}
	cats, err := st.ListCategories()
	if err != nil {
		t.Fatalf("list categories: %v", err)
	}
	childCount := 0
	for _, c := range cats {
		if c.ParentID != nil {
			childCount++
		}
	}
	if childCount != 1 {
		t.Fatalf("child categories = %d, want 1", childCount)
	}
}
