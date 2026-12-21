package service

import (
	"errors"
	"net/url"
	"strings"

	"nextnav/internal/store"
)

type CreateLinkInput struct {
	CategoryID   int64
	Title        string
	URL          string
	BackupURL    *string
	Description  *string
	IconPath     *string
	IconURL      *string
	Sort         *int64
	IsPrivate    *bool
	OpenInNewTab *bool
	SkipCheck    bool
}

type BatchCreateLinkInput struct {
	Title string
	URL   string
}

type BatchCreateLinkResult struct {
	CreatedCount int `json:"createdCount"`
	SkippedCount int `json:"skippedCount"`
}

type UpdateLinkInput struct {
	CategoryID      *int64
	Title           *string
	URL             *string
	BackupURL       *string
	Description     *string
	IconPath        *string
	IconURL         *string
	Sort            *int64
	IsPrivate       *bool
	OpenInNewTab    *bool // nil 表示跟随站点全局设置
	OpenInNewTabSet bool  // 为 true 时才写入 OpenInNewTab
	SkipCheck       *bool
}

func cleanIconURL(raw *string) *string {
	if raw == nil {
		return nil
	}
	v := strings.TrimSpace(*raw)
	if v == "" {
		return nil
	}
	return &v
}

func (s *Service) GetLinkDTO(id int64) (*LinkDTO, error) {
	l, err := s.store.GetLink(id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return s.toLinkDTO(l)
}

func (s *Service) CreateLink(input CreateLinkInput) (*LinkDTO, error) {
	if _, err := s.store.GetCategory(input.CategoryID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	dup, err := s.store.CategoryHasDuplicateLink(input.CategoryID, input.URL)
	if err != nil {
		return nil, err
	}
	if dup {
		return nil, ErrDuplicateLink
	}

	var sortVal int64 = 10
	if input.Sort != nil {
		sortVal = *input.Sort
	}

	priv := false
	if input.IsPrivate != nil {
		priv = *input.IsPrivate
	}

	host := hostOf(input.URL)

	iconPath, err := s.resolveStoredIcon(input.IconPath)
	if err != nil {
		return nil, err
	}
	var iconSource *string
	if iconPath != nil {
		iconSource = strPtr(iconSourceFetch)
	}

	l := &store.Link{
		CategoryID:   input.CategoryID,
		Title:        input.Title,
		URL:          input.URL,
		BackupURL:    input.BackupURL,
		Description:  input.Description,
		IconPath:     iconPath,
		IconSource:   iconSource,
		IconURL:      cleanIconURL(input.IconURL),
		Sort:         sortVal,
		IsPrivate:    priv,
		OpenInNewTab: input.OpenInNewTab,
		SkipCheck:    input.SkipCheck,
		LastStatus:   "unknown",
		Host:         host,
	}

	id, err := s.store.CreateLink(l)
	if err != nil {
		if errors.Is(err, store.ErrDuplicate) {
			return nil, ErrDuplicateLink
		}
		return nil, err
	}
	return s.GetLinkDTO(id)
}

func (s *Service) UpdateLink(id int64, input UpdateLinkInput) (*LinkDTO, error) {
	cur, err := s.store.GetLink(id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	catID := cur.CategoryID
	if input.CategoryID != nil {
		exists, err := s.store.CategoryExists(*input.CategoryID)
		if err != nil || !exists {
			return nil, ErrNotFound
		}
		catID = *input.CategoryID
	}

	if _, err := s.store.GetCategory(catID); err != nil {
		return nil, err
	}

	title := cur.Title
	if input.Title != nil {
		title = strings.TrimSpace(*input.Title)
	}

	linkURL := cur.URL
	if input.URL != nil {
		linkURL = strings.TrimSpace(*input.URL)
	}

	desc := cur.Description
	if input.Description != nil {
		desc = input.Description
	}

	backupURL := cur.BackupURL
	if input.BackupURL != nil {
		backupURL = input.BackupURL
	}

	priv := cur.IsPrivate
	if input.IsPrivate != nil {
		priv = *input.IsPrivate
	}

	sortVal := cur.Sort
	if input.Sort != nil {
		sortVal = *input.Sort
	}

	openInNewTab := cur.OpenInNewTab
	if input.OpenInNewTabSet {
		openInNewTab = input.OpenInNewTab
	}

	skipCheck := cur.SkipCheck
	if input.SkipCheck != nil {
		skipCheck = *input.SkipCheck
	}
	skipJustEnabled := skipCheck && !cur.SkipCheck

	host := hostOf(linkURL)

	iconPath := cur.IconPath
	iconSource := cur.IconSource
	if input.IconPath != nil {
		nextPath, err := s.resolveStoredIcon(input.IconPath)
		if err != nil {
			return nil, err
		}
		iconPath = nextPath
		iconSource = nil
		if nextPath != nil {
			iconSource = strPtr(iconSourceFetch)
		}
	}

	iconURL := cur.IconURL
	if input.IconURL != nil {
		iconURL = cleanIconURL(input.IconURL)
		if iconURL != nil && (cur.IconURL == nil || *iconURL != *cur.IconURL) &&
			(input.IconPath == nil || (cur.IconPath != nil && *input.IconPath == *cur.IconPath)) {
			iconPath = nil
			iconSource = nil
		}
	}

	l := &store.Link{
		ID:           id,
		CategoryID:   catID,
		Title:        title,
		URL:          linkURL,
		BackupURL:    backupURL,
		Description:  desc,
		IconPath:     iconPath,
		IconSource:   iconSource,
		IconURL:      iconURL,
		Sort:         sortVal,
		IsPrivate:    priv,
		OpenInNewTab: openInNewTab,
		SkipCheck:    skipCheck,
		Host:         host,
	}

	if err := s.store.UpdateLink(l); err != nil {
		if errors.Is(err, store.ErrDuplicate) {
			return nil, ErrDuplicateLink
		}
		return nil, err
	}
	if skipJustEnabled {
		if err := s.store.ClearLinkCheck(id); err != nil {
			return nil, err
		}
	}
	if cur.IconPath != nil && *cur.IconPath != "" &&
		(iconPath == nil || *iconPath != *cur.IconPath) {
		s.CleanupIconIfUnreferenced(*cur.IconPath)
	}
	return s.GetLinkDTO(id)
}

func (s *Service) DeleteLink(id int64) error {
	l, err := s.store.GetLink(id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if err := s.store.DeleteLink(id); err != nil {
		return err
	}
	if l.IconPath != nil {
		s.CleanupIconIfUnreferenced(*l.IconPath)
	}
	return nil
}

func (s *Service) ReorderLinks(categoryID int64, ids []int64) error {
	if categoryID <= 0 || len(ids) == 0 {
		return store.ErrInvalidLinkOrder
	}
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		if id <= 0 || seen[id] {
			return store.ErrInvalidLinkOrder
		}
		seen[id] = true
	}
	return s.store.ReorderLinks(categoryID, ids)
}

func (s *Service) toLinkDTO(l *store.Link) (*LinkDTO, error) {
	catName := ""
	if cat, err := s.store.GetCategory(l.CategoryID); err == nil {
		catName = cat.Name
	}
	return s.toLinkDTOWith(l, catName, s.faviconServiceURL()), nil
}

func (s *Service) toLinkDTOWith(l *store.Link, catName, faviconService string) *LinkDTO {
	return &LinkDTO{
		ID:            l.ID,
		Title:         l.Title,
		URL:           l.URL,
		BackupURL:     l.BackupURL,
		Description:   l.Description,
		IconURL:       s.resolveDisplayIconURL(l.IconPath, l.IconURL, l.URL, faviconService),
		IconPath:      l.IconPath,
		CustomIconURL: l.IconURL,
		CategoryID:    l.CategoryID,
		CategoryName:  catName,
		IsPrivate:     l.IsPrivate,
		OpenInNewTab:  l.OpenInNewTab,
		SkipCheck:     l.SkipCheck,
		Status:        l.LastStatus,
		Sort:          l.Sort,
		LastCheckedAt: l.LastCheckedAt,
	}
}

// ListAdminLinks returns all links for management views with category names.
func (s *Service) ListAdminLinks() ([]LinkDTO, error) {
	allLinks, err := s.store.ListLinks(true)
	if err != nil {
		return nil, err
	}
	cats, err := s.store.ListCategories()
	if err != nil {
		return nil, err
	}
	names := make(map[int64]string, len(cats))
	for _, c := range cats {
		names[c.ID] = c.Name
	}
	faviconService := s.faviconServiceURL()
	out := make([]LinkDTO, 0, len(allLinks))
	for i := range allLinks {
		out = append(out, *s.toLinkDTOWith(&allLinks[i], names[allLinks[i].CategoryID], faviconService))
	}
	return out, nil
}

func (s *Service) BatchDeleteLinks(ids []int64) (int64, error) {
	icons := make([]string, 0, len(ids))
	for _, id := range ids {
		if l, err := s.store.GetLink(id); err == nil && l.IconPath != nil {
			icons = append(icons, *l.IconPath)
		}
	}
	n, err := s.store.BatchDeleteLinks(ids)
	if err != nil {
		return n, err
	}
	for _, p := range icons {
		s.CleanupIconIfUnreferenced(p)
	}
	return n, nil
}

func (s *Service) BatchCreateLinks(categoryID int64, inputs []BatchCreateLinkInput) (*BatchCreateLinkResult, error) {
	if _, err := s.store.GetCategory(categoryID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	result := &BatchCreateLinkResult{}
	seen := make(map[string]struct{}, len(inputs))
	for _, input := range inputs {
		linkURL := strings.TrimSpace(input.URL)
		if linkURL == "" {
			result.SkippedCount++
			continue
		}
		if _, exists := seen[linkURL]; exists {
			result.SkippedCount++
			continue
		}
		seen[linkURL] = struct{}{}

		_, err := s.CreateLink(CreateLinkInput{
			CategoryID: categoryID,
			Title:      input.Title,
			URL:        linkURL,
		})
		if errors.Is(err, ErrDuplicateLink) {
			result.SkippedCount++
			continue
		}
		if err != nil {
			return result, err
		}
		result.CreatedCount++
	}
	return result, nil
}

func (s *Service) BatchMoveLinks(ids []int64, targetCategoryID int64) (int64, error) {
	if _, err := s.store.GetCategory(targetCategoryID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return 0, ErrNotFound
		}
		return 0, err
	}
	n, err := s.store.BatchMoveLinks(ids, targetCategoryID)
	if err != nil {
		if errors.Is(err, store.ErrDuplicate) {
			return 0, ErrDuplicateLink
		}
		return 0, err
	}
	return n, nil
}

func hostOf(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	h := strings.ToLower(u.Hostname())
	return strings.TrimPrefix(h, "www.")
}
