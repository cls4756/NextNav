package handler

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"nextnav/internal/httpx"
	"nextnav/internal/service"
	"nextnav/internal/slogx"
	"nextnav/internal/store"
)

// maxBackupImportBytes 是备份导入请求体上限，容纳含大量链接与描述的完整备份。
const maxBackupImportBytes = 64 << 20

// maxBatchCreateLinkBytes 是批量建链请求体上限，容纳浏览器书签目录中的大量链接。
const maxBatchCreateLinkBytes = 8 << 20

// maxBatchCreateLinks 限制单次批量导入的链接数量。
const maxBatchCreateLinks = 5000

func validURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return false
	}
	return u.Scheme == "http" || u.Scheme == "https"
}

func normalizeLinkTitle(title, rawURL string) string {
	title = strings.TrimSpace(title)
	if title != "" {
		return title
	}
	u, _ := url.Parse(rawURL)
	return strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
}

// --- links ---

type linkReq struct {
	CategoryID   int64   `json:"categoryId"`
	Title        string  `json:"title"`
	URL          string  `json:"url"`
	BackupURL    *string `json:"backupUrl"`
	Description  *string `json:"description"`
	IconPath     *string `json:"iconPath"`
	IconURL      *string `json:"iconUrl"`
	Sort         *int64  `json:"sort"`
	IsPrivate    *bool   `json:"isPrivate"`
	OpenInNewTab *bool   `json:"openInNewTab"`
	SkipCheck    bool    `json:"skipCheck"`
}

func (a *API) CreateLink(w http.ResponseWriter, r *http.Request) {
	var req linkReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	req.URL = strings.TrimSpace(req.URL)
	if !validURL(req.URL) {
		httpx.FailField(w, http.StatusBadRequest, "invalid_url", "URL 必须是 http 或 https 地址", "url")
		return
	}
	req.Title = normalizeLinkTitle(req.Title, req.URL)
	if len([]rune(req.Title)) > 128 {
		httpx.FailField(w, http.StatusBadRequest, "invalid_name", "标题最多 128 个字符", "title")
		return
	}
	if req.CategoryID <= 0 {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "分类不存在", "categoryId")
		return
	}

	d, err := a.Service.CreateLink(service.CreateLinkInput{
		CategoryID:   req.CategoryID,
		Title:        req.Title,
		URL:          req.URL,
		BackupURL:    req.BackupURL,
		Description:  req.Description,
		IconPath:     req.IconPath,
		IconURL:      req.IconURL,
		Sort:         req.Sort,
		IsPrivate:    req.IsPrivate,
		OpenInNewTab: req.OpenInNewTab,
		SkipCheck:    req.SkipCheck,
	})
	if errors.Is(err, service.ErrNotFound) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "分类不存在", "categoryId")
		return
	}
	if errors.Is(err, service.ErrInvalidIconPath) {
		httpx.FailField(w, http.StatusBadRequest, "invalid_icon", "图标文件不存在", "iconPath")
		return
	}
	if errors.Is(err, service.ErrDuplicateLink) {
		httpx.Fail(w, http.StatusConflict, "duplicate_link", "该分类下已存在相同链接")
		return
	}
	if err != nil {
		slogx.Error("创建链接失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存失败")
		return
	}
	slogx.Debug("创建链接成功", "linkId", d.ID, "title", d.Title, "categoryId", d.CategoryID)
	httpx.JSON(w, http.StatusCreated, d)
}

func (a *API) UpdateLink(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(r)
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "链接不存在")
		return
	}
	var req struct {
		CategoryID   *int64                 `json:"categoryId"`
		Title        *string                `json:"title"`
		URL          *string                `json:"url"`
		BackupURL    httpx.Optional[string] `json:"backupUrl"`
		Description  httpx.Optional[string] `json:"description"`
		IconPath     httpx.Optional[string] `json:"iconPath"`
		IconURL      httpx.Optional[string] `json:"iconUrl"`
		Sort         *int64                 `json:"sort"`
		IsPrivate    *bool                  `json:"isPrivate"`
		OpenInNewTab httpx.Optional[bool]   `json:"openInNewTab"`
		SkipCheck    *bool                  `json:"skipCheck"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}

	if req.Title != nil {
		t := strings.TrimSpace(*req.Title)
		if t == "" {
			httpx.FailField(w, http.StatusBadRequest, "invalid_name", "标题不能为空", "title")
			return
		}
	}
	if req.URL != nil {
		u := strings.TrimSpace(*req.URL)
		if !validURL(u) {
			httpx.FailField(w, http.StatusBadRequest, "invalid_url", "URL 必须是 http 或 https 地址", "url")
			return
		}
	}

	// Verify link existence
	if _, err := a.Service.GetLinkDTO(id); errors.Is(err, service.ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "链接不存在")
		return
	}

	// 显式 null 表示清空；空串由 service 统一归一化为 nil。
	d, err := a.Service.UpdateLink(id, service.UpdateLinkInput{
		CategoryID:      req.CategoryID,
		Title:           req.Title,
		URL:             req.URL,
		BackupURL:       req.BackupURL.ValueOrEmpty(),
		Description:     req.Description.ValueOrEmpty(),
		IconPath:        req.IconPath.ValueOrEmpty(),
		IconURL:         req.IconURL.ValueOrEmpty(),
		Sort:            req.Sort,
		IsPrivate:       req.IsPrivate,
		OpenInNewTab:    req.OpenInNewTab.Value,
		OpenInNewTabSet: req.OpenInNewTab.Set,
		SkipCheck:       req.SkipCheck,
	})
	if errors.Is(err, service.ErrNotFound) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "分类不存在", "categoryId")
		return
	}
	if errors.Is(err, service.ErrInvalidIconPath) {
		httpx.FailField(w, http.StatusBadRequest, "invalid_icon", "图标文件不存在", "iconPath")
		return
	}
	if errors.Is(err, service.ErrDuplicateLink) {
		httpx.Fail(w, http.StatusConflict, "duplicate_link", "该分类下已存在相同链接")
		return
	}
	if err != nil {
		slogx.Error("更新链接失败", "linkId", id, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存失败")
		return
	}
	slogx.Debug("更新链接成功", "linkId", id, "title", d.Title, "categoryId", d.CategoryID)
	httpx.JSON(w, http.StatusOK, d)
}

func (a *API) DeleteLink(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(r)
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "链接不存在")
		return
	}
	if err := a.Service.DeleteLink(id); err != nil {
		if errors.Is(err, service.ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "链接不存在")
			return
		}
		slogx.Error("删除链接失败", "linkId", id, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "删除失败")
		return
	}
	slogx.Debug("删除链接成功", "linkId", id)
	w.WriteHeader(http.StatusNoContent)
}

// --- categories ---

func (a *API) CreateCategory(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name        string  `json:"name"`
		ParentID    *int64  `json:"parentId"`
		Sort        *int64  `json:"sort"`
		IsPrivate   bool    `json:"isPrivate"`
		Description *string `json:"description"`
		Icon        *string `json:"icon"`
		IconPath    *string `json:"iconPath"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || len([]rune(req.Name)) > 64 {
		httpx.FailField(w, http.StatusBadRequest, "invalid_name", "名称需为 1–64 个字符", "name")
		return
	}

	icon := req.Icon
	if icon == nil {
		icon = req.IconPath
	}

	id, err := a.Service.CreateCategory(service.CreateCategoryInput{
		Name:        req.Name,
		ParentID:    req.ParentID,
		Sort:        req.Sort,
		IsPrivate:   req.IsPrivate,
		Description: req.Description,
		Icon:        icon,
	})
	if errors.Is(err, service.ErrNotFound) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "父级分类不存在", "parentId")
		return
	}
	if errors.Is(err, service.ErrInvalidParent) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "只支持两级分类", "parentId")
		return
	}
	if err != nil {
		slogx.Error("创建分类失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存失败")
		return
	}
	slogx.Debug("创建分类成功", "categoryId", id, "name", req.Name)
	httpx.JSON(w, http.StatusCreated, map[string]any{"id": id, "name": req.Name})
}

func (a *API) UpdateCategory(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(r)
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "分类不存在")
		return
	}
	var req struct {
		Name        *string `json:"name"`
		ParentID    *int64  `json:"parentId"`
		Sort        *int64  `json:"sort"`
		IsPrivate   *bool   `json:"isPrivate"`
		Description *string `json:"description"`
		Icon        *string `json:"icon"`
		IconPath    *string `json:"iconPath"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}

	if req.Name != nil {
		n := strings.TrimSpace(*req.Name)
		if n == "" || len([]rune(n)) > 64 {
			httpx.FailField(w, http.StatusBadRequest, "invalid_name", "名称需为 1–64 个字符", "name")
			return
		}
	}

	icon := req.Icon
	if icon == nil {
		icon = req.IconPath
	}

	name, err := a.Service.UpdateCategory(id, service.UpdateCategoryInput{
		Name:        req.Name,
		ParentID:    req.ParentID,
		Sort:        req.Sort,
		IsPrivate:   req.IsPrivate,
		Description: req.Description,
		Icon:        icon,
	})
	if errors.Is(err, service.ErrNotFound) {
		if req.ParentID != nil && *req.ParentID > 0 {
			httpx.FailField(w, http.StatusBadRequest, "bad_request", "父级分类不存在", "parentId")
			return
		}
		httpx.Fail(w, http.StatusNotFound, "not_found", "分类不存在")
		return
	}
	if errors.Is(err, service.ErrSelfParent) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "分类不能作为自己的父级", "parentId")
		return
	}
	if errors.Is(err, service.ErrSubcategoriesExist) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "该主分类下包含子分类，无法移动为二级分类", "parentId")
		return
	}
	if errors.Is(err, service.ErrInvalidParent) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "只支持两级分类", "parentId")
		return
	}
	if err != nil {
		slogx.Error("更新分类失败", "id", id, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存失败")
		return
	}
	slogx.Debug("更新分类成功", "categoryId", id, "name", name)
	httpx.JSON(w, http.StatusOK, map[string]any{"id": id, "name": name})
}

func (a *API) DeleteCategory(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(r)
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "分类不存在")
		return
	}

	mode := r.URL.Query().Get("links")
	var targetID int64
	if mode == "move" {
		t, err := parseIntQuery(r, "moveToCategoryId")
		if err != nil {
			httpx.FailField(w, http.StatusBadRequest, "bad_request", "目标分类不存在", "moveToCategoryId")
			return
		}
		targetID = t
	}

	err := a.Service.DeleteCategory(id, mode, targetID)
	if errors.Is(err, service.ErrNotFound) {
		if mode == "move" {
			httpx.FailField(w, http.StatusBadRequest, "bad_request", "目标分类不存在", "moveToCategoryId")
			return
		}
		httpx.Fail(w, http.StatusNotFound, "not_found", "分类不存在")
		return
	}
	if errors.Is(err, service.ErrInvalidParent) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "不能移动到被删除的分类", "moveToCategoryId")
		return
	}
	if errors.Is(err, service.ErrLinkExistsInCategory) {
		httpx.Fail(w, http.StatusConflict, "link_exists_in_category", "该分类下仍有链接，请指定 links=delete 或 links=move")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "未知的链接处理方式")
		return
	}
	slogx.Debug("删除分类成功", "categoryId", id, "links", mode, "moveToCategoryId", targetID)
	w.WriteHeader(http.StatusNoContent)
}

// --- settings ---

func (a *API) UpdateSettings(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name              *string `json:"name"`
		Subtitle          *string `json:"subtitle"`
		Description       *string `json:"description"`
		FaviconServiceURL *string `json:"faviconServiceUrl"`
		OpenInNewTab      *bool   `json:"openInNewTab"`
		RequireLogin      *bool   `json:"requireLogin"`
		HideLoginIcon     *bool   `json:"hideLoginIcon"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}

	if req.Name != nil {
		v := strings.TrimSpace(*req.Name)
		if v == "" || len([]rune(v)) > 64 {
			httpx.FailField(w, http.StatusBadRequest, "invalid_name", "站点名需为 1–64 个字符", "name")
			return
		}
	}
	site, err := a.Service.UpdateSettings(service.UpdateSettingsInput{
		Name:              req.Name,
		Subtitle:          req.Subtitle,
		Description:       req.Description,
		FaviconServiceURL: req.FaviconServiceURL,
		OpenInNewTab:      req.OpenInNewTab,
		RequireLogin:      req.RequireLogin,
		HideLoginIcon:     req.HideLoginIcon,
	})
	if errors.Is(err, service.ErrInvalidSetting) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_setting", err.Error())
		return
	}
	if err != nil {
		slogx.Error("更新站点设置失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存设置失败")
		return
	}
	slogx.Debug("更新站点设置成功", "name", site.Name)
	httpx.JSON(w, http.StatusOK, map[string]any{"site": site})
}

func (a *API) UpdateAppearanceSettings(w http.ResponseWriter, r *http.Request) {
	var req service.UpdateAppearanceSettingsInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}

	appearance, err := a.Service.UpdateAppearanceSettings(req)
	if errors.Is(err, service.ErrInvalidSetting) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_setting", err.Error())
		return
	}
	if err != nil {
		slogx.Error("更新外观设置失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存设置失败")
		return
	}
	slogx.Debug("更新外观设置成功", "defaultTheme", appearance.DefaultTheme, "mobileLayout", appearance.MobileLayout)
	httpx.JSON(w, http.StatusOK, map[string]any{"appearance": appearance})
}

func (a *API) UpdateSecuritySettings(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionTTLHours int `json:"sessionTtlHours"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	security, err := a.Service.UpdateSecuritySettings(req.SessionTTLHours)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_security_setting", err.Error())
		return
	}
	slogx.Debug("更新安全设置成功", "sessionTtlHours", req.SessionTTLHours)
	httpx.JSON(w, http.StatusOK, map[string]any{"security": security})
}

func (a *API) UpdateFetchSettings(w http.ResponseWriter, r *http.Request) {
	var req service.UpdateFetchSettingsInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}

	fetch, err := a.Service.UpdateFetchSettings(req)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_fetch_setting", err.Error())
		return
	}
	slogx.Debug("更新抓取设置成功", "metaTimeoutMs", fetch.MetaTimeoutMs, "healthTimeoutMs", fetch.HealthTimeoutMs,
		"checkInterval", fetch.CheckInterval)
	httpx.JSON(w, http.StatusOK, map[string]any{"fetch": fetch})
}

func (a *API) UpdateAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CurrentPassword string `json:"currentPassword"`
		Username        string `json:"username"`
		NewPassword     string `json:"newPassword"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}

	user, err := a.Service.UpdateAccount(req.CurrentPassword, req.Username, req.NewPassword)
	if errors.Is(err, service.ErrBadCredentials) {
		httpx.FailField(w, http.StatusUnauthorized, "bad_credentials", "当前密码不正确", "currentPassword")
		return
	}
	if errors.Is(err, service.ErrWeakPassword) {
		httpx.FailField(w, http.StatusBadRequest, "weak_password", "密码至少 8 位", "newPassword")
		return
	}
	if errors.Is(err, service.ErrInvalidUsername) {
		httpx.FailField(w, http.StatusBadRequest, "invalid_name", "用户名需为 1–32 个字符", "username")
		return
	}
	if err != nil {
		slogx.Error("更新账户失败", "username", req.Username, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存失败")
		return
	}
	slogx.Debug("更新管理员账户成功", "username", user, "passwordChanged", req.NewPassword != "")
	response := map[string]any{"username": user}
	if req.NewPassword != "" {
		response["expiresAt"] = a.issueSession(w, r)
	}
	httpx.JSON(w, http.StatusOK, response)
}

// --- batch operations ---

func (a *API) BatchCreateLinks(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CategoryID int64 `json:"categoryId"`
		Links      []struct {
			Title string `json:"title"`
			URL   string `json:"url"`
		} `json:"links"`
	}
	if err := httpx.DecodeJSONWithLimit(r, &req, maxBatchCreateLinkBytes); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确或超过 "+formatMegabytes(maxBatchCreateLinkBytes))
		return
	}
	if req.CategoryID <= 0 {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "分类不存在", "categoryId")
		return
	}
	if len(req.Links) == 0 {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "请选择至少一条链接", "links")
		return
	}
	if len(req.Links) > maxBatchCreateLinks {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", fmt.Sprintf("单次最多导入 %d 条链接", maxBatchCreateLinks), "links")
		return
	}

	inputs := make([]service.BatchCreateLinkInput, len(req.Links))
	for i, item := range req.Links {
		linkURL := strings.TrimSpace(item.URL)
		if !validURL(linkURL) {
			httpx.FailField(w, http.StatusBadRequest, "invalid_url", fmt.Sprintf("第 %d 条链接地址无效", i+1), "links")
			return
		}
		title := normalizeLinkTitle(item.Title, linkURL)
		if len([]rune(title)) > 128 {
			httpx.FailField(w, http.StatusBadRequest, "invalid_name", fmt.Sprintf("第 %d 条链接标题超过 128 个字符", i+1), "links")
			return
		}
		inputs[i] = service.BatchCreateLinkInput{Title: title, URL: linkURL}
	}

	res, err := a.Service.BatchCreateLinks(req.CategoryID, inputs)
	if errors.Is(err, service.ErrNotFound) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "分类不存在", "categoryId")
		return
	}
	if err != nil {
		slogx.Error("批量创建链接失败", "categoryId", req.CategoryID, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "批量导入失败")
		return
	}
	slogx.Debug("批量创建链接成功", "categoryId", req.CategoryID, "createdCount", res.CreatedCount, "skippedCount", res.SkippedCount)
	httpx.JSON(w, http.StatusOK, res)
}

func (a *API) BatchDeleteLinks(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs []int64 `json:"ids"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	n, err := a.Service.BatchDeleteLinks(req.IDs)
	if err != nil {
		slogx.Error("批量删除链接失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "批量删除失败")
		return
	}
	slogx.Debug("批量删除链接成功", "requested", len(req.IDs), "deletedCount", n)
	httpx.JSON(w, http.StatusOK, map[string]int64{"deletedCount": n})
}

func (a *API) BatchMoveLinks(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs        []int64 `json:"ids"`
		CategoryID int64   `json:"categoryId"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	if req.CategoryID <= 0 {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "目标分类不存在", "categoryId")
		return
	}
	n, err := a.Service.BatchMoveLinks(req.IDs, req.CategoryID)
	if errors.Is(err, service.ErrNotFound) {
		httpx.FailField(w, http.StatusBadRequest, "bad_request", "目标分类不存在", "categoryId")
		return
	}
	if errors.Is(err, service.ErrDuplicateLink) {
		httpx.Fail(w, http.StatusConflict, "duplicate_link", "目标分类下已存在相同链接")
		return
	}
	if err != nil {
		slogx.Error("批量移动链接失败", "categoryId", req.CategoryID, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "批量移动失败")
		return
	}
	slogx.Debug("批量移动链接成功", "requested", len(req.IDs), "movedCount", n, "categoryId", req.CategoryID)
	httpx.JSON(w, http.StatusOK, map[string]int64{"movedCount": n})
}

func (a *API) ReorderLinks(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CategoryID int64   `json:"categoryId"`
		IDs        []int64 `json:"ids"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "请求格式不正确")
		return
	}
	err := a.Service.ReorderLinks(req.CategoryID, req.IDs)
	if errors.Is(err, store.ErrInvalidLinkOrder) {
		httpx.Fail(w, http.StatusConflict, "invalid_link_order", "链接列表已变化，请刷新后重试")
		return
	}
	if err != nil {
		slogx.Error("保存链接顺序失败", "categoryId", req.CategoryID, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "保存顺序失败")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- tokens ---

func (a *API) GetToken(w http.ResponseWriter, r *http.Request) {
	token := a.Service.GetToken()
	if token == "" {
		httpx.JSON(w, http.StatusOK, map[string]any{"token": nil})
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"token": token})
}

func (a *API) CreateToken(w http.ResponseWriter, r *http.Request) {
	raw, err := a.Service.GenerateToken()
	if err != nil {
		slogx.Error("生成Token失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "生成 Token 失败")
		return
	}
	slogx.Debug("生成 API Token 成功")
	httpx.JSON(w, http.StatusOK, map[string]any{"token": raw})
}

func (a *API) DeleteToken(w http.ResponseWriter, r *http.Request) {
	if err := a.Service.RevokeToken(); err != nil {
		slogx.Error("撤回Token失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "撤回 Token 失败")
		return
	}
	slogx.Debug("撤回 API Token 成功")
	w.WriteHeader(http.StatusNoContent)
}

// --- backup ---

func (a *API) ExportBackup(w http.ResponseWriter, r *http.Request) {
	data, err := a.Service.ExportData()
	if err != nil {
		slogx.Error("导出备份数据失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "备份导出失败")
		return
	}
	slogx.Debug("导出备份数据成功", "categories", len(data.Categories), "links", len(data.Links))
	httpx.JSON(w, http.StatusOK, data)
}

func (a *API) ImportBackup(w http.ResponseWriter, r *http.Request) {
	mode := r.URL.Query().Get("mode")
	if mode != "overwrite" {
		mode = "merge"
	}
	var data store.BackupData
	if err := httpx.DecodeJSONWithLimit(r, &data, maxBackupImportBytes); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "导入文件格式不正确或超过 "+formatMegabytes(maxBackupImportBytes))
		return
	}
	res, err := a.Service.ImportData(&data, mode)
	if errors.Is(err, store.ErrInvalidBackup) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_backup", err.Error())
		return
	}
	if err != nil {
		slogx.Error("导入备份数据失败", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "internal", "备份导入失败")
		return
	}
	slogx.Debug("导入备份数据成功", "mode", mode, "categories", res.ImportedCategories, "links", res.ImportedLinks)
	httpx.JSON(w, http.StatusOK, res)
}

func parseIntQuery(r *http.Request, key string) (int64, error) {
	v := r.URL.Query().Get(key)
	if v == "" {
		return 0, errors.New("missing " + key)
	}
	return strconv.ParseInt(v, 10, 64)
}
