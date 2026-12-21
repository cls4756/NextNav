package service_test

import (
	"bytes"
	"errors"
	"strings"
	"testing"

	"nextnav/internal/service"
	"nextnav/internal/store"
)

var samplePNG = []byte{
	0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
	0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
	0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41,
	0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
	0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
	0x42, 0x60, 0x82,
}

func newTestService(t *testing.T) (*service.Service, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return service.New(st), st
}

func TestReorderLinks(t *testing.T) {
	svc, st := newTestService(t)
	rootID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "分组"})
	if err != nil {
		t.Fatal(err)
	}
	categoryID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "子分类", ParentID: &rootID})
	if err != nil {
		t.Fatal(err)
	}
	var ids []int64
	for _, title := range []string{"第一条", "第二条", "第三条"} {
		link, err := svc.CreateLink(service.CreateLinkInput{
			CategoryID: categoryID, Title: title, URL: "https://example.com/" + title,
		})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, link.ID)
	}
	other, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: rootID, Title: "其他分类", URL: "https://example.com/other",
	})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name       string
		categoryID int64
		ids        []int64
	}{
		{name: "空列表", categoryID: categoryID},
		{name: "无效分类", ids: ids},
		{name: "遗漏链接", categoryID: categoryID, ids: ids[:2]},
		{name: "重复链接", categoryID: categoryID, ids: []int64{ids[0], ids[0], ids[2]}},
		{name: "无效ID", categoryID: categoryID, ids: []int64{ids[0], 0, ids[2]}},
		{name: "跨分类回滚", categoryID: categoryID, ids: []int64{ids[2], ids[1], other.ID}},
		{name: "不存在链接回滚", categoryID: categoryID, ids: []int64{ids[2], ids[1], 999999}},
		{name: "不存在分类", categoryID: 999999, ids: ids},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if err := svc.ReorderLinks(test.categoryID, test.ids); !errors.Is(err, store.ErrInvalidLinkOrder) {
				t.Fatalf("期望排序校验错误，得到 %v", err)
			}
			for _, id := range ids {
				link, err := st.GetLink(id)
				if err != nil || link.Sort != 10 {
					t.Fatalf("失败后原顺序被修改：%+v，%v", link, err)
				}
			}
		})
	}
	reordered := []int64{ids[2], ids[0], ids[1]}
	if err := svc.ReorderLinks(categoryID, reordered); err != nil {
		t.Fatal(err)
	}
	for index, id := range reordered {
		link, err := svc.GetLinkDTO(id)
		if err != nil || link.Sort != int64((index+1)*10) || link.CategoryID != categoryID {
			t.Fatalf("排序未持久化：%+v，%v", link, err)
		}
	}
	home, err := svc.GetHome(true)
	if err != nil {
		t.Fatal(err)
	}
	for index, link := range home.Groups[0].Categories[0].Links {
		if link.ID != reordered[index] {
			t.Fatalf("首页顺序错误：%+v", home.Groups)
		}
	}
	if link, err := st.GetLink(other.ID); err != nil || link.Sort != 10 {
		t.Fatalf("其他分类排序被修改：%+v，%v", link, err)
	}
}

func TestUpdateCustomIconReplacesPreviousIcon(t *testing.T) {
	svc, _ := newTestService(t)
	categoryID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "分类"})
	if err != nil {
		t.Fatal(err)
	}
	path, err := svc.SaveIconContent(samplePNG, "old.png")
	if err != nil {
		t.Fatal(err)
	}
	link, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: categoryID, Title: "站点", URL: "https://example.com", IconPath: &path,
	})
	if err != nil {
		t.Fatal(err)
	}
	customURL := "https://example.com/actual-logo.png"
	updated, err := svc.UpdateLink(link.ID, service.UpdateLinkInput{IconURL: &customURL, IconPath: &path})
	if err != nil {
		t.Fatal(err)
	}
	if updated.IconURL == nil || *updated.IconURL != customURL || updated.IconPath != nil {
		t.Fatalf("自定义链接未替换旧图标：%+v", updated)
	}
	home, err := svc.GetHome(true)
	if err != nil {
		t.Fatal(err)
	}
	if icon := home.Groups[0].Links[0].IconURL; icon == nil || *icon != customURL {
		t.Fatalf("首页未使用自定义图标：%v", icon)
	}
	newPath, err := svc.SaveIconContent(samplePNG, "new.png")
	if err != nil {
		t.Fatal(err)
	}
	uploaded, err := svc.SetLinkIcon(link.ID, &newPath)
	if err != nil {
		t.Fatal(err)
	}
	if uploaded.IconURL == nil || *uploaded.IconURL != "/"+newPath {
		t.Fatalf("后续上传的图标未生效：%+v", uploaded)
	}
	nextURL := "https://example.com/next-logo.png"
	replaced, err := svc.UpdateLink(link.ID, service.UpdateLinkInput{IconURL: &nextURL})
	if err != nil {
		t.Fatal(err)
	}
	if replaced.IconURL == nil || *replaced.IconURL != nextURL || replaced.IconPath != nil {
		t.Fatalf("仅修改图标链接未替换旧图标：%+v", replaced)
	}
}

func TestCookieKeyPersistsAndRotates(t *testing.T) {
	svc, st := newTestService(t)
	if err := svc.InitAdmin("admin", "oldpass123", false); err != nil {
		t.Fatalf("init admin: %v", err)
	}

	originalKey := svc.CookieKey()
	restarted := service.New(st)
	if !bytes.Equal(originalKey, restarted.CookieKey()) {
		t.Fatal("cookie key should survive restart")
	}

	user, err := svc.UpdateAccount("oldpass123", "", "newpass123")
	if err != nil {
		t.Fatalf("change password: %v", err)
	}
	if user != "admin" {
		t.Fatalf("expected admin username, got %q", user)
	}
	rotatedKey := svc.CookieKey()
	if bytes.Equal(originalKey, rotatedKey) {
		t.Fatal("cookie key should rotate after password change")
	}

	restarted = service.New(st)
	if !bytes.Equal(rotatedKey, restarted.CookieKey()) {
		t.Fatal("rotated cookie key should survive restart")
	}
	if _, ok := svc.Authenticate("admin", "oldpass123"); ok {
		t.Fatal("old password should no longer authenticate")
	}
	if _, ok := svc.Authenticate("admin", "newpass123"); !ok {
		t.Fatal("new password should authenticate")
	}

	beforeRename := svc.CookieKey()
	if _, err := svc.UpdateAccount("newpass123", "newname", ""); err != nil {
		t.Fatalf("change username: %v", err)
	}
	if !bytes.Equal(beforeRename, svc.CookieKey()) {
		t.Fatal("username-only change should not rotate cookie key")
	}
}

func TestCategoryBusinessRules(t *testing.T) {
	svc, _ := newTestService(t)

	// 1. 创建根分类
	rootID, err := svc.CreateCategory(service.CreateCategoryInput{
		Name: "主分类",
	})
	if err != nil {
		t.Fatalf("create root category: %v", err)
	}

	// 2. 创建二级分类
	childID, err := svc.CreateCategory(service.CreateCategoryInput{
		Name:     "子分类",
		ParentID: &rootID,
	})
	if err != nil {
		t.Fatalf("create child category: %v", err)
	}

	// 3. 尝试以二级分类为父级（违反两级分类限制）
	_, err = svc.CreateCategory(service.CreateCategoryInput{
		Name:     "三级分类",
		ParentID: &childID,
	})
	if !errors.Is(err, service.ErrInvalidParent) {
		t.Fatalf("expected ErrInvalidParent, got %v", err)
	}

	// 4. 尝试把自己设为父级
	_, err = svc.UpdateCategory(rootID, service.UpdateCategoryInput{
		ParentID: &rootID,
	})
	if !errors.Is(err, service.ErrSelfParent) {
		t.Fatalf("expected ErrSelfParent, got %v", err)
	}

	// 5. 拥有子分类的主分类不能降级为二级分类
	otherRootID, err := svc.CreateCategory(service.CreateCategoryInput{
		Name: "另一个主分类",
	})
	if err != nil {
		t.Fatalf("create other root: %v", err)
	}

	_, err = svc.UpdateCategory(rootID, service.UpdateCategoryInput{
		ParentID: &otherRootID,
	})
	if !errors.Is(err, service.ErrSubcategoriesExist) {
		t.Fatalf("expected ErrSubcategoriesExist, got %v", err)
	}
}

func TestRootCategoryPrivacy(t *testing.T) {
	svc, _ := newTestService(t)

	publicID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "公开分类"})
	if err != nil {
		t.Fatalf("create public category: %v", err)
	}
	privateID, err := svc.CreateCategory(service.CreateCategoryInput{
		Name:      "私有分类",
		IsPrivate: true,
	})
	if err != nil {
		t.Fatalf("create private category: %v", err)
	}
	if _, err := svc.CreateCategory(service.CreateCategoryInput{
		Name:     "私有子分类",
		ParentID: &privateID,
	}); err != nil {
		t.Fatalf("create private child category: %v", err)
	}

	adminHome, err := svc.GetHome(true)
	if err != nil {
		t.Fatalf("get admin home: %v", err)
	}
	groups := make(map[int64]service.GroupDTO, len(adminHome.Groups))
	for _, group := range adminHome.Groups {
		groups[group.ID] = group
	}
	if group, ok := groups[privateID]; !ok || !group.IsPrivate {
		t.Fatalf("expected private root category flag for admin, got %#v", group)
	}
	if group, ok := groups[publicID]; !ok || group.IsPrivate {
		t.Fatalf("expected public root category flag for admin, got %#v", group)
	}

	guestHome, err := svc.GetHome(false)
	if err != nil {
		t.Fatalf("get guest home: %v", err)
	}
	for _, group := range guestHome.Groups {
		if group.ID == privateID {
			t.Fatal("private root category should not be visible to guests")
		}
		if group.ID == publicID && group.IsPrivate {
			t.Fatal("public root category should remain public")
		}
	}
}

func TestLinkBusinessRules(t *testing.T) {
	svc, _ := newTestService(t)

	catID, err := svc.CreateCategory(service.CreateCategoryInput{
		Name: "技术资源",
	})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}

	// 1. 创建链接
	link, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "GitHub",
		URL:        "https://github.com",
	})
	if err != nil {
		t.Fatalf("create link: %v", err)
	}
	if link.CategoryName != "技术资源" {
		t.Errorf("expected CategoryName '技术资源', got %s", link.CategoryName)
	}

	// 2. 相同分类下重复链接应报错
	_, err = svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "GitHub 镜像",
		URL:        "https://github.com",
	})
	if !errors.Is(err, service.ErrDuplicateLink) {
		t.Fatalf("expected ErrDuplicateLink, got %v", err)
	}

}

func TestBatchCreateLinksSkipsDuplicates(t *testing.T) {
	svc, _ := newTestService(t)
	catID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "书签导入"})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}
	if _, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "已有",
		URL:        "https://existing.example.com",
	}); err != nil {
		t.Fatalf("create existing link: %v", err)
	}

	res, err := svc.BatchCreateLinks(catID, []service.BatchCreateLinkInput{
		{Title: "已有", URL: "https://existing.example.com"},
		{Title: "新增一", URL: "https://one.example.com"},
		{Title: "重复新增", URL: "https://one.example.com"},
		{Title: "新增二", URL: "https://two.example.com"},
	})
	if err != nil {
		t.Fatalf("batch create links: %v", err)
	}
	if res.CreatedCount != 2 || res.SkippedCount != 2 {
		t.Fatalf("result = %+v, want created 2 skipped 2", res)
	}

	links, err := svc.ListAdminLinks()
	if err != nil {
		t.Fatalf("list links: %v", err)
	}
	if len(links) != 3 {
		t.Fatalf("link count = %d, want 3", len(links))
	}

	if _, err := svc.BatchCreateLinks(999999, []service.BatchCreateLinkInput{
		{Title: "不存在分类", URL: "https://missing.example.com"},
	}); !errors.Is(err, service.ErrNotFound) {
		t.Fatalf("missing category err = %v, want ErrNotFound", err)
	}
}

func TestLinkIconRules(t *testing.T) {
	svc, st := newTestService(t)

	catID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "图标测试"})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}

	// 未保存过的路径一律拒绝，防止数据库引用任意文件
	missing := "icons/asset/ab/cd/0000000000000000.png"
	_, err = svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "Bad Icon",
		URL:        "https://example.com/bad",
		IconPath:   &missing,
	})
	if !errors.Is(err, service.ErrInvalidIconPath) {
		t.Fatalf("expected ErrInvalidIconPath on create, got %v", err)
	}

	link, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "Good",
		URL:        "https://example.com/good",
	})
	if err != nil {
		t.Fatalf("create link: %v", err)
	}

	// 上传后可写入，且 source 记为 upload
	updated, err := svc.SaveLinkIconUpload(link.ID, samplePNG, "icon.png")
	if err != nil {
		t.Fatalf("save icon upload: %v", err)
	}
	if updated.IconPath == nil || *updated.IconPath == "" || updated.IconURL == nil {
		t.Fatalf("expected icon path/url, got %+v", updated)
	}

	// 改 URL 时未传 iconPath，图标保持不变
	otherURL := "https://example.com/good2"
	kept, err := svc.UpdateLink(link.ID, service.UpdateLinkInput{URL: &otherURL})
	if err != nil {
		t.Fatalf("update link: %v", err)
	}
	if kept.IconPath == nil || *kept.IconPath != *updated.IconPath {
		t.Fatalf("icon should be preserved, got %v", kept.IconPath)
	}

	// 清空后文件被回收
	cleared, err := svc.SetLinkIcon(link.ID, nil)
	if err != nil {
		t.Fatalf("clear icon: %v", err)
	}
	if cleared.IconPath != nil {
		t.Fatalf("expected nil iconPath after clear, got %v", *cleared.IconPath)
	}
	if cleared.IconURL == nil || *cleared.IconURL != "/api/favicon/example.com" {
		t.Fatalf("expected fallback favicon url after clear, got %v", cleared.IconURL)
	}
	if n, err := st.CountIconReferences(*updated.IconPath); err != nil || n != 0 {
		t.Fatalf("expected 0 references after clear, got %d err=%v", n, err)
	}
}

func TestDefaultSortAndOrder(t *testing.T) {
	svc, st := newTestService(t)

	// 1. 验证分类默认排序为 10
	catID1, err := svc.CreateCategory(service.CreateCategoryInput{Name: "分类1"})
	if err != nil {
		t.Fatalf("create category 1: %v", err)
	}
	cat1, err := st.GetCategory(catID1)
	if err != nil {
		t.Fatalf("get category 1: %v", err)
	}
	if cat1.Sort != 10 {
		t.Errorf("expected cat1 sort 10, got %d", cat1.Sort)
	}

	catID2, err := svc.CreateCategory(service.CreateCategoryInput{Name: "分类2"})
	if err != nil {
		t.Fatalf("create category 2: %v", err)
	}
	cat2, err := st.GetCategory(catID2)
	if err != nil {
		t.Fatalf("get category 2: %v", err)
	}
	if cat2.Sort != 10 {
		t.Errorf("expected cat2 sort 10, got %d", cat2.Sort)
	}

	// 验证同排序下分类按添加先后顺序排布
	cats, err := st.ListCategories()
	if err != nil {
		t.Fatalf("list categories: %v", err)
	}
	if len(cats) < 2 || cats[0].ID != catID1 || cats[1].ID != catID2 {
		t.Errorf("expected category order [cat1, cat2], got %#v", cats)
	}

	// 2. 验证链接默认排序为 10
	link1, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID1,
		Title:      "站点1",
		URL:        "https://example.com/1",
	})
	if err != nil {
		t.Fatalf("create link 1: %v", err)
	}
	if link1.Sort != 10 {
		t.Errorf("expected link1 sort 10, got %d", link1.Sort)
	}

	link2, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID1,
		Title:      "站点2",
		URL:        "https://example.com/2",
	})
	if err != nil {
		t.Fatalf("create link 2: %v", err)
	}
	if link2.Sort != 10 {
		t.Errorf("expected link2 sort 10, got %d", link2.Sort)
	}

	// 验证同排序下链接按添加先后顺序排布
	links, err := st.ListLinks(true)
	if err != nil {
		t.Fatalf("list links: %v", err)
	}
	if len(links) < 2 || links[0].ID != link1.ID || links[1].ID != link2.ID {
		t.Errorf("expected link order [link1, link2], got %#v", links)
	}
}

func TestSampleSortValuesUnder100(t *testing.T) {
	_, st := newTestService(t)

	if err := st.SeedSample(); err != nil {
		t.Fatalf("seed sample: %v", err)
	}

	cats, err := st.ListCategories()
	if err != nil {
		t.Fatalf("list categories: %v", err)
	}
	for _, c := range cats {
		if c.Sort >= 100 {
			t.Errorf("category %q has sort %d, expected < 100", c.Name, c.Sort)
		}
	}

	links, err := st.ListLinks(true)
	if err != nil {
		t.Fatalf("list links: %v", err)
	}
	for _, l := range links {
		if l.Sort >= 100 {
			t.Errorf("link %q has sort %d, expected < 100", l.Title, l.Sort)
		}
	}
}

func TestCleanDomain(t *testing.T) {
	cases := []struct {
		input    string
		expected string
		wantErr  bool
	}{
		{"www.baidu.com", "www.baidu.com", false},
		{"https://www.baidu.com/some/path", "www.baidu.com", false},
		{"http://github.com:8080", "github.com:8080", false},
		{"sub.domain.org/", "sub.domain.org", false},
		{"   ", "", true},
		{"invalid space.com", "", true},
	}

	for _, c := range cases {
		got, err := service.CleanDomain(c.input)
		if c.wantErr && err == nil {
			t.Errorf("expected error for %q, got %q", c.input, got)
		} else if !c.wantErr && err != nil {
			t.Errorf("unexpected error for %q: %v", c.input, err)
		} else if !c.wantErr && got != c.expected {
			t.Errorf("CleanDomain(%q) = %q, expected %q", c.input, got, c.expected)
		}
	}
}

func TestLinkWithCustomIconURL(t *testing.T) {
	svc, st := newTestService(t)

	catID, err := svc.CreateCategory(service.CreateCategoryInput{
		Name: "分类",
	})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}

	// 1. 创建带网络图片链接 (iconUrl) 的 Link
	iconURL := "https://example.com/logo.png"
	link1, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "站点1",
		URL:        "https://example.com/1",
		IconURL:    &iconURL,
	})
	if err != nil {
		t.Fatalf("create link with url icon: %v", err)
	}
	if link1.IconURL == nil || *link1.IconURL != iconURL {
		t.Errorf("expected iconUrl %q, got %#v", iconURL, link1.IconURL)
	}
	if link1.CustomIconURL == nil || *link1.CustomIconURL != iconURL {
		t.Errorf("expected customIconUrl %q, got %#v", iconURL, link1.CustomIconURL)
	}
	if link1.IconPath != nil {
		t.Errorf("expected nil iconPath, got %#v", link1.IconPath)
	}

	// 验证首页聚合数据 (GetHome) 能正确携带外部地址 IconURL
	homeData, err := svc.GetHome(true)
	if err != nil {
		t.Fatalf("get home: %v", err)
	}
	foundLink := false
	for _, g := range homeData.Groups {
		for _, l := range g.Links {
			if l.ID == link1.ID {
				foundLink = true
				if l.IconURL == nil || *l.IconURL != iconURL {
					t.Errorf("home link IconURL expected %q, got %#v", iconURL, l.IconURL)
				}
			}
		}
	}
	if !foundLink {
		t.Errorf("link1 not found in home groups")
	}

	// 2. 模拟上传本地图标，此时优先展示本地图标，但 customIconUrl 依然保留
	uploadedPath, err := svc.SaveIconContent([]byte{
		0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
		0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
		0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
		0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
		0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
		0x42, 0x60, 0x82,
	}, "test.png")
	if err != nil {
		t.Fatalf("save icon content: %v", err)
	}

	linkWithBoth, err := svc.UpdateLink(link1.ID, service.UpdateLinkInput{
		IconPath: &uploadedPath,
	})
	if err != nil {
		t.Fatalf("update link with iconPath: %v", err)
	}
	expectedLocalURL := "/" + uploadedPath
	if linkWithBoth.IconURL == nil || *linkWithBoth.IconURL != expectedLocalURL {
		t.Errorf("expected local icon %q, got %#v", expectedLocalURL, linkWithBoth.IconURL)
	}
	if linkWithBoth.CustomIconURL == nil || *linkWithBoth.CustomIconURL != iconURL {
		t.Errorf("expected customIconUrl preserved %q, got %#v", iconURL, linkWithBoth.CustomIconURL)
	}

	// 3. 删除本地图标后，自动回退展示 customIconUrl
	clearedLocal, err := svc.SetLinkIcon(link1.ID, nil)
	if err != nil {
		t.Fatalf("clear local icon: %v", err)
	}
	if clearedLocal.IconURL == nil || *clearedLocal.IconURL != iconURL {
		t.Errorf("expected fallback to customIconUrl %q, got %#v", iconURL, clearedLocal.IconURL)
	}
	if clearedLocal.IconPath != nil {
		t.Errorf("expected nil iconPath, got %#v", clearedLocal.IconPath)
	}

	// 4. 验证删除时不会报错
	if err := svc.DeleteLink(link1.ID); err != nil {
		t.Fatalf("delete link: %v", err)
	}

	_ = st
}

func TestFormatFaviconURLAndExtractDomain(t *testing.T) {
	// 测试 ExtractDomain
	tests := []struct {
		rawURL string
		expect string
	}{
		{"https://www.amjun.com", "www.amjun.com"},
		{"http://github.com/nextnav/web", "github.com"},
		{"baidu.com", "baidu.com"},
		{"https://sub.domain.co.uk:8080/path?query=1", "sub.domain.co.uk:8080"},
		{"https://example.com:443/path", "example.com"},
		{"http://example.com:80/path", "example.com"},
		{"http://nas.local:5000/panel", "nas.local:5000"},
		{"", ""},
	}
	for _, tt := range tests {
		got := service.ExtractDomain(tt.rawURL)
		if got != tt.expect {
			t.Errorf("ExtractDomain(%q) = %q, want %q", tt.rawURL, got, tt.expect)
		}
	}

	// 测试 FormatFaviconURL
	fmtTests := []struct {
		template string
		domain   string
		expect   string
	}{
		{"https://a.favicon.im/", "www.amjun.com", "https://a.favicon.im/www.amjun.com"},
		{"https://a.favicon.im", "www.amjun.com", "https://a.favicon.im/www.amjun.com"},
		{"https://nav.amjun.com/api/favicon/{domain}.png", "www.amjun.com", "https://nav.amjun.com/api/favicon/www.amjun.com.png"},
		{"/api/favicon/{domain}.png", "baidu.com", "/api/favicon/baidu.com.png"},
		{"/api/favicon/{domain}", "nas.local:5000", "/api/favicon/nas.local:5000"},
		{"https://favicon.splitbee.io/?url={domain}", "v2ex.com", "https://favicon.splitbee.io/?url=v2ex.com"},
		{"", "v2ex.com", ""},
	}
	for _, tt := range fmtTests {
		got := service.FormatFaviconURL(tt.template, tt.domain)
		if got != tt.expect {
			t.Errorf("FormatFaviconURL(%q, %q) = %q, want %q", tt.template, tt.domain, got, tt.expect)
		}
	}
}

func TestFaviconServicePriority(t *testing.T) {
	svc, _ := newTestService(t)

	// 配置全局 Favicon 服务
	favURL := "https://a.favicon.im/{domain}"
	if _, err := svc.UpdateSettings(service.UpdateSettingsInput{
		FaviconServiceURL: &favURL,
	}); err != nil {
		t.Fatalf("配置 Favicon 服务: %v", err)
	}

	catID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "测试分类"})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}

	// 1. 无上传、无单独外链 -> 应走全局 Favicon 服务拼接
	l1, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "站点1",
		URL:        "https://www.amjun.com/index.html",
	})
	if err != nil {
		t.Fatalf("create link 1: %v", err)
	}
	if l1.IconURL == nil || *l1.IconURL != "https://a.favicon.im/www.amjun.com" {
		t.Fatalf("expected global favicon URL 'https://a.favicon.im/www.amjun.com', got %v", l1.IconURL)
	}

	// 2. 单独配置了图标链接 (CustomIconURL) -> 应覆盖全局 Favicon 服务
	customURL := "https://custom.icon.png"
	l2, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "站点2",
		URL:        "https://www.amjun.com/page2",
		IconURL:    &customURL,
	})
	if err != nil {
		t.Fatalf("create link 2: %v", err)
	}
	if l2.IconURL == nil || *l2.IconURL != customURL {
		t.Fatalf("expected custom icon URL %q, got %v", customURL, l2.IconURL)
	}

	// 3. 上传了本地图标 (IconPath) -> 最高优先级
	relPath, err := svc.SaveIconContent([]byte("fake image data"), "icon.png")
	if err != nil {
		t.Fatalf("save icon content: %v", err)
	}
	l3, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "站点3",
		URL:        "https://www.amjun.com/page3",
		IconPath:   &relPath,
		IconURL:    &customURL,
	})
	if err != nil {
		t.Fatalf("create link 3: %v", err)
	}
	if l3.IconURL == nil || *l3.IconURL != "/"+relPath {
		t.Fatalf("expected local icon path '/%s', got %v", relPath, l3.IconURL)
	}
}

func TestFaviconServiceKeepsPortForLocalProxy(t *testing.T) {
	svc, _ := newTestService(t)
	catID, err := svc.CreateCategory(service.CreateCategoryInput{Name: "端口分类"})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}

	// 本站图标代理支持端口，端口需原样带入
	localProxy := "/api/favicon/{domain}"
	if _, err := svc.UpdateSettings(service.UpdateSettingsInput{FaviconServiceURL: &localProxy}); err != nil {
		t.Fatalf("配置本站图标代理: %v", err)
	}
	l1, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "端口站点",
		URL:        "http://nas.local:5000/panel",
	})
	if err != nil {
		t.Fatalf("create link: %v", err)
	}
	if l1.IconURL == nil || *l1.IconURL != "/api/favicon/nas.local:5000" {
		t.Fatalf("expected local proxy URL with port, got %v", l1.IconURL)
	}

	// 公共图标服务不认端口，只传主机名
	publicProxy := "https://www.google.com/s2/favicons?domain={domain}"
	if _, err := svc.UpdateSettings(service.UpdateSettingsInput{FaviconServiceURL: &publicProxy}); err != nil {
		t.Fatalf("配置公共图标服务: %v", err)
	}
	l2, err := svc.CreateLink(service.CreateLinkInput{
		CategoryID: catID,
		Title:      "端口站点2",
		URL:        "http://nas.local:5001/panel",
	})
	if err != nil {
		t.Fatalf("create link 2: %v", err)
	}
	if l2.IconURL == nil || *l2.IconURL != "https://www.google.com/s2/favicons?domain=nas.local" {
		t.Fatalf("expected public service URL without port, got %v", l2.IconURL)
	}
}

// 修改账号沿用与初始化一致的密码与用户名规则。
func TestUpdateAccountValidatesCredentials(t *testing.T) {
	svc, _ := newTestService(t)
	if err := svc.InitAdmin("admin", "oldpass123", false); err != nil {
		t.Fatalf("init admin: %v", err)
	}

	if _, err := svc.UpdateAccount("oldpass123", "", "1234567"); !errors.Is(err, service.ErrWeakPassword) {
		t.Fatalf("短密码 err = %v, want ErrWeakPassword", err)
	}
	if _, err := svc.UpdateAccount("oldpass123", strings.Repeat("名", 33), ""); !errors.Is(err, service.ErrInvalidUsername) {
		t.Fatalf("超长用户名 err = %v, want ErrInvalidUsername", err)
	}
	if _, err := svc.UpdateAccount("oldpass123", "   ", ""); err != nil {
		t.Fatalf("空白用户名应视为不修改: %v", err)
	}
	if _, ok := svc.Authenticate("admin", "oldpass123"); !ok {
		t.Fatal("校验失败不应改动既有密码")
	}

	if _, err := svc.UpdateAccount("oldpass123", "新账号", "newpass123"); err != nil {
		t.Fatalf("更新账号: %v", err)
	}
	if name, ok := svc.Authenticate("新账号", "newpass123"); !ok || name != "新账号" {
		t.Fatalf("新凭据不可用: name=%q ok=%v", name, ok)
	}
}
