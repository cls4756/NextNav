package service

type LinkDTO struct {
	ID            int64   `json:"id"`
	Title         string  `json:"title"`
	URL           string  `json:"url"`
	BackupURL     *string `json:"backupUrl"`
	Description   *string `json:"description"`
	IconURL       *string `json:"iconUrl"`
	IconPath      *string `json:"iconPath"`
	CustomIconURL *string `json:"customIconUrl,omitempty"`
	CategoryID    int64   `json:"categoryId"`
	CategoryName  string  `json:"categoryName,omitempty"`
	IsPrivate     bool    `json:"isPrivate"`
	OpenInNewTab  *bool   `json:"openInNewTab"`
	SkipCheck     bool    `json:"skipCheck"`
	Status        string  `json:"status"`
	Sort          int64   `json:"sort"`
	LastCheckedAt *int64  `json:"lastCheckedAt"`
	MatchedField  string  `json:"matchedField,omitempty"`
}

type CategoryDTO struct {
	ID          int64     `json:"id"`
	Name        string    `json:"name"`
	IconURL     *string   `json:"iconUrl"`
	Icon        *string   `json:"icon,omitempty"`
	Description *string   `json:"description,omitempty"`
	Sort        int64     `json:"sort"`
	IsPrivate   bool      `json:"isPrivate"`
	Links       []LinkDTO `json:"links"`
	ParentID    *int64    `json:"parentId,omitempty"`
}

type GroupDTO struct {
	ID          int64         `json:"id"`
	Name        string        `json:"name"`
	IconURL     *string       `json:"iconUrl"`
	Icon        *string       `json:"icon,omitempty"`
	Description *string       `json:"description,omitempty"`
	Sort        int64         `json:"sort"`
	IsPrivate   bool          `json:"isPrivate"`
	Links       []LinkDTO     `json:"links"`
	Categories  []CategoryDTO `json:"categories"`
}

type PublicSiteDTO struct {
	Name                      string            `json:"name"`
	Subtitle                  string            `json:"subtitle"`
	Description               string            `json:"description"`
	BackgroundLight           string            `json:"backgroundLight"`
	BackgroundDark            string            `json:"backgroundDark"`
	LogoURL                   *string           `json:"logoUrl"`
	LogoMode                  string            `json:"logoMode"`
	LogoText                  string            `json:"logoText"`
	OpenInNewTab              bool              `json:"openInNewTab"`
	FaviconServiceURL         string            `json:"faviconServiceUrl"`
	DefaultTheme              string            `json:"defaultTheme"`
	CardDensity               string            `json:"cardDensity"`
	SidebarWidth              string            `json:"sidebarWidth"`
	ContentWidth              string            `json:"contentWidth"`
	SubCategoryLayout         string            `json:"subCategoryLayout"`
	CategoryInitialState      string            `json:"categoryInitialState"`
	CategoryAccordion         bool              `json:"categoryAccordion"`
	HideCategoryIcons         bool              `json:"hideCategoryIcons"`
	SearchEnabled             bool              `json:"searchEnabled"`
	SearchEngines             []SearchEngineDTO `json:"searchEngines"`
	SearchEngine              int               `json:"searchEngine"`
	Announcement              string            `json:"announcement"`
	FooterText                string            `json:"footerText"`
	CustomCSS                 string            `json:"customCss"`
	CustomHeader              string            `json:"customHeader"`
	CustomFooter              string            `json:"customFooter"`
	RequireLogin              bool              `json:"requireLogin"`
	HideLoginIcon             bool              `json:"hideLoginIcon"`
	MobileLayout              string            `json:"mobileLayout"`
	MobileTileColumns         int               `json:"mobileTileColumns"`
	MobileSearchEnabled       bool              `json:"mobileSearchEnabled"`
	MobileSearchPosition      string            `json:"mobileSearchPosition"`
	MobileAnnouncementEnabled bool              `json:"mobileAnnouncementEnabled"`
	MobileHiddenCategoryIDs   []int64           `json:"mobileHiddenCategoryIds"`
}

type HomeDTO struct {
	Site   PublicSiteDTO `json:"site"`
	Groups []GroupDTO    `json:"groups"`
}
