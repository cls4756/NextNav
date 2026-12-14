package service

import (
	"path/filepath"
	"strings"

	"nextnav/internal/store"
)

// IconURL converts a stored icon path into a public URL, or returns it as-is for emoji.
func IconURL(path string) *string {
	if path == "" {
		return nil
	}
	if strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") || strings.HasPrefix(path, "data:") {
		return &path
	}
	if !strings.Contains(path, "/") && !strings.Contains(path, "\\") && !strings.Contains(path, ".") {
		return &path
	}
	u := "/" + strings.TrimPrefix(filepath.ToSlash(path), "/")
	return &u
}

func (s *Service) resolveDisplayIconURL(iconPath, customIconURL *string, linkURL, faviconService string) *string {
	if iconPath != nil && *iconPath != "" {
		return IconURL(*iconPath)
	}
	if customIconURL != nil && *customIconURL != "" {
		return customIconURL
	}
	faviconService = strings.TrimSpace(faviconService)
	if faviconService != "" && linkURL != "" {
		domain := ExtractDomain(linkURL)
		if domain != "" {
			res := FormatFaviconURL(faviconService, faviconDomainForTemplate(faviconService, domain))
			if res != "" {
				return &res
			}
		}
	}
	return nil
}

func (s *Service) GetPublicSite() PublicSiteDTO {
	basic := s.GetBasicSettings()
	bgLight := s.store.GetSetting("site.backgroundLight", "")
	bgDark := s.store.GetSetting("site.backgroundDark", "")
	logo := s.store.GetSetting("site.logo_path", "")
	logoMode := s.siteSetting(settingSiteLogoMode, LogoModeIconText)
	if !validLogoMode(logoMode) {
		logoMode = LogoModeIconText
	}
	logoText := s.store.GetSetting(settingSiteLogoText, "")
	if logoText == "" {
		logoText = "NextNav"
	}

	var logoURL *string
	if logo != "" {
		u := "/" + strings.TrimPrefix(filepath.ToSlash(logo), "/")
		logoURL = &u
	}
	if logoMode == LogoModeImage && logoURL == nil {
		logoMode = LogoModeIconText
	}

	theme := s.siteSetting(settingSiteDefaultTheme, ThemeSystem)
	if !validTheme(theme) {
		theme = ThemeSystem
	}
	density := s.siteSetting(settingSiteCardDensity, CardDensityComfortable)
	if !validCardDensity(density) {
		density = CardDensityComfortable
	}
	sidebarWidth := s.siteSetting(settingSiteSidebarWidth, SidebarWidthNormal)
	if !validSidebarWidth(sidebarWidth) {
		sidebarWidth = SidebarWidthNormal
	}
	contentWidth := s.siteSetting(settingSiteContentWidth, ContentWidthNormal)
	if !validContentWidth(contentWidth) {
		contentWidth = ContentWidthNormal
	}
	subLayout := s.siteSetting(settingSiteSubCategoryLayout, SubCategoryLayoutStack)
	if !validSubCategoryLayout(subLayout) {
		subLayout = SubCategoryLayoutStack
	}
	categoryInitialState := s.siteSetting(settingSiteCategoryInitialState, CategoryInitialStateExpanded)
	if !validCategoryInitialState(categoryInitialState) {
		categoryInitialState = CategoryInitialStateExpanded
	}
	engines := s.searchEngines()
	engineIndex := s.settingInt(settingSiteSearchEngine, 0)
	if engineIndex < 0 || engineIndex > len(engines) {
		engineIndex = 0
	}

	mobileLayout := s.siteSetting(settingSiteMobileLayout, MobileLayoutCards)
	if !validMobileLayout(mobileLayout) {
		mobileLayout = MobileLayoutCards
	}
	mobileTileColumns := s.settingInt(settingSiteMobileTileColumns, defaultMobileTileColumns)
	if mobileTileColumns < minMobileTileColumns || mobileTileColumns > maxMobileTileColumns {
		mobileTileColumns = defaultMobileTileColumns
	}
	mobileSearchPosition := s.siteSetting(settingSiteMobileSearchPosition, MobileSearchPositionHero)
	if !validMobileSearchPosition(mobileSearchPosition) {
		mobileSearchPosition = MobileSearchPositionHero
	}

	return PublicSiteDTO{
		Name:                      basic.Name,
		Subtitle:                  basic.Subtitle,
		Description:               basic.Description,
		BackgroundLight:           bgLight,
		BackgroundDark:            bgDark,
		LogoURL:                   logoURL,
		LogoMode:                  logoMode,
		LogoText:                  logoText,
		OpenInNewTab:              basic.OpenInNewTab,
		FaviconServiceURL:         basic.FaviconServiceURL,
		DefaultTheme:              theme,
		CardDensity:               density,
		SidebarWidth:              sidebarWidth,
		ContentWidth:              contentWidth,
		SubCategoryLayout:         subLayout,
		CategoryInitialState:      categoryInitialState,
		CategoryAccordion:         s.siteBool(settingSiteCategoryAccordion, false),
		HideCategoryIcons:         s.siteBool(settingSiteHideCategoryIcons, false),
		SearchEnabled:             s.siteBool(settingSiteSearchEnabled, true),
		SearchEngines:             engines,
		SearchEngine:              engineIndex,
		Announcement:              s.store.GetSetting(settingSiteAnnouncement, ""),
		FooterText:                s.store.GetSetting(settingSiteFooterText, ""),
		CustomCSS:                 s.store.GetSetting(settingSiteCustomCSS, ""),
		CustomHeader:              s.store.GetSetting(settingSiteCustomHeader, ""),
		CustomFooter:              s.store.GetSetting(settingSiteCustomFooter, ""),
		RequireLogin:              basic.RequireLogin,
		HideLoginIcon:             basic.HideLoginIcon,
		MobileLayout:              mobileLayout,
		MobileTileColumns:         mobileTileColumns,
		MobileSearchEnabled:       s.siteBool(settingSiteMobileSearchEnabled, true),
		MobileSearchPosition:      mobileSearchPosition,
		MobileAnnouncementEnabled: s.siteBool(settingSiteMobileAnnouncementEnabled, false),
		MobileHiddenCategoryIDs:   s.mobileHiddenCategoryIDs(),
	}
}

// GetHome returns the aggregated home data containing site info and category groups.
func (s *Service) GetHome(admin bool) (HomeDTO, error) {
	groups, err := s.BuildCategoryTree(admin, true)
	if err != nil {
		return HomeDTO{}, err
	}
	return HomeDTO{
		Site:   s.GetPublicSite(),
		Groups: groups,
	}, nil
}

// ListAdminCategories returns the full category tree with links for management views.
func (s *Service) ListAdminCategories() ([]GroupDTO, error) {
	return s.BuildCategoryTree(true, true)
}

// BuildCategoryTree constructs a two-level category tree with optional links.
func (s *Service) BuildCategoryTree(admin, withLinks bool) ([]GroupDTO, error) {
	if !admin && s.RequireLogin() {
		return nil, ErrLoginRequired
	}
	cats, err := s.store.ListCategories()
	if err != nil {
		return nil, err
	}

	children := map[int64][]store.Category{}
	var roots []store.Category
	for _, c := range cats {
		if c.ParentID != nil && *c.ParentID > 0 {
			children[*c.ParentID] = append(children[*c.ParentID], c)
		} else {
			roots = append(roots, c)
		}
	}

	linksByCat := map[int64][]LinkDTO{}
	if withLinks {
		allLinks, err := s.store.ListLinks(admin)
		if err != nil {
			return nil, err
		}
		faviconService := s.faviconServiceURL()
		for _, l := range allLinks {
			displayIconURL := s.resolveDisplayIconURL(l.IconPath, l.IconURL, l.URL, faviconService)

			linksByCat[l.CategoryID] = append(linksByCat[l.CategoryID], LinkDTO{
				ID:            l.ID,
				Title:         l.Title,
				URL:           l.URL,
				BackupURL:     l.BackupURL,
				Description:   l.Description,
				IconURL:       displayIconURL,
				IconPath:      l.IconPath,
				CustomIconURL: l.IconURL,
				CategoryID:    l.CategoryID,
				IsPrivate:     l.IsPrivate,
				OpenInNewTab:  l.OpenInNewTab,
				Status:        l.LastStatus,
				Sort:          l.Sort,
				LastCheckedAt: l.LastCheckedAt,
			})
		}
	}

	visible := func(c store.Category) bool {
		return admin || !c.IsPrivate
	}

	out := make([]GroupDTO, 0, len(roots))
	for _, g := range roots {
		if !visible(g) {
			continue
		}
		iconStr := ""
		if g.IconPath != nil {
			iconStr = *g.IconPath
		}
		gd := GroupDTO{
			ID:          g.ID,
			Name:        g.Name,
			IconURL:     IconURL(iconStr),
			Icon:        g.IconPath,
			Description: g.Description,
			Sort:        g.Sort,
			IsPrivate:   g.IsPrivate,
			Links:       append([]LinkDTO{}, linksByCat[g.ID]...),
			Categories:  []CategoryDTO{},
		}
		for _, c := range children[g.ID] {
			if !visible(c) {
				continue
			}
			cIconStr := ""
			if c.IconPath != nil {
				cIconStr = *c.IconPath
			}
			pid := g.ID
			gd.Categories = append(gd.Categories, CategoryDTO{
				ID:          c.ID,
				Name:        c.Name,
				IconURL:     IconURL(cIconStr),
				Icon:        c.IconPath,
				Description: c.Description,
				Sort:        c.Sort,
				IsPrivate:   c.IsPrivate,
				ParentID:    &pid,
				Links:       append([]LinkDTO{}, linksByCat[c.ID]...),
			})
		}
		if gd.Links == nil {
			gd.Links = []LinkDTO{}
		}
		out = append(out, gd)
	}
	return out, nil
}
