package service

import (
	"errors"
	"fmt"
	"strings"
)

// ErrInvalidSetting 表示管理端提交的站点设置不合法。
var ErrInvalidSetting = errors.New("invalid site setting")

const (
	maxSiteSubtitleLen = 64
	maxSiteTextLen     = 200

	settingSiteRequireLogin      = "site.require_login"
	settingSiteHideLoginIcon     = "site.hide_login_icon"
	settingSiteFaviconServiceURL = "site.favicon_service_url"
	defaultFaviconServiceURL     = "/api/favicon/{domain}"
)

// BasicSettingsDTO 是公开的基础站点信息，供前台标题、图标服务与访问控制使用；
// 外观与自定义代码由 /api/settings/appearance 与 /api/home 提供。
type BasicSettingsDTO struct {
	Name              string `json:"name"`
	Subtitle          string `json:"subtitle"`
	Description       string `json:"description"`
	FaviconServiceURL string `json:"faviconServiceUrl"`
	OpenInNewTab      bool   `json:"openInNewTab"`
	RequireLogin      bool   `json:"requireLogin"`
	HideLoginIcon     bool   `json:"hideLoginIcon"`
}

// UpdateSettingsInput 描述基础站点信息与访问偏好；空值表示不修改。
type UpdateSettingsInput struct {
	Name              *string
	Subtitle          *string
	Description       *string
	FaviconServiceURL *string
	OpenInNewTab      *bool
	RequireLogin      *bool
	HideLoginIcon     *bool
}

func (s *Service) faviconServiceURL() string {
	return s.store.GetSetting(settingSiteFaviconServiceURL, defaultFaviconServiceURL)
}

// GetBasicSettings 返回基础站点设置。
func (s *Service) GetBasicSettings() BasicSettingsDTO {
	return BasicSettingsDTO{
		Name:              s.store.GetSetting("site.name", "NextNav"),
		Subtitle:          s.store.GetSetting("site.subtitle", ""),
		Description:       s.store.GetSetting("site.description", ""),
		FaviconServiceURL: s.faviconServiceURL(),
		OpenInNewTab:      s.store.GetSetting("link.open_in_new_tab", "1") == "1",
		RequireLogin:      s.RequireLogin(),
		HideLoginIcon:     s.hideLoginIcon(),
	}
}

// UpdateSettings 保存基础站点设置，返回更新后的基础站点信息。
func (s *Service) UpdateSettings(input UpdateSettingsInput) (BasicSettingsDTO, error) {
	values := make(map[string]string)
	if input.Name != nil {
		values["site.name"] = strings.TrimSpace(*input.Name)
	}
	if input.Subtitle != nil {
		subtitle := strings.TrimSpace(*input.Subtitle)
		if len([]rune(subtitle)) > maxSiteSubtitleLen {
			return BasicSettingsDTO{}, fmt.Errorf("%w: 站点副标题需不超过 %d 个字符", ErrInvalidSetting, maxSiteSubtitleLen)
		}
		values["site.subtitle"] = subtitle
	}
	if input.Description != nil {
		desc := strings.TrimSpace(*input.Description)
		if len([]rune(desc)) > maxSiteTextLen {
			return BasicSettingsDTO{}, fmt.Errorf("%w: 站点描述需不超过 %d 个字符", ErrInvalidSetting, maxSiteTextLen)
		}
		values["site.description"] = desc
	}
	if input.FaviconServiceURL != nil {
		values[settingSiteFaviconServiceURL] = strings.TrimSpace(*input.FaviconServiceURL)
	}
	if input.OpenInNewTab != nil {
		values["link.open_in_new_tab"] = boolSetting(*input.OpenInNewTab)
	}
	if input.RequireLogin != nil {
		values[settingSiteRequireLogin] = boolSetting(*input.RequireLogin)
	}
	if input.HideLoginIcon != nil {
		values[settingSiteHideLoginIcon] = boolSetting(*input.HideLoginIcon)
	}
	if err := s.validateLoginEntry(input); err != nil {
		return BasicSettingsDTO{}, err
	}
	if err := s.store.SetSettings(values); err != nil {
		return BasicSettingsDTO{}, fmt.Errorf("保存站点设置: %w", err)
	}
	return s.GetBasicSettings(), nil
}

// RequireLogin 表示访客必须登录后才能读取导航内容。
func (s *Service) RequireLogin() bool {
	return s.siteBool(settingSiteRequireLogin, false)
}

// hideLoginIcon 读取前台是否隐藏右下角登录入口，未配置时为 false。
func (s *Service) hideLoginIcon() bool {
	return s.siteBool(settingSiteHideLoginIcon, false)
}

// validateLoginEntry 校验本次提交后的访问偏好组合：整站仅登录可见时必须保留登录入口。
func (s *Service) validateLoginEntry(input UpdateSettingsInput) error {
	requireLogin := s.RequireLogin()
	if input.RequireLogin != nil {
		requireLogin = *input.RequireLogin
	}
	hideLoginIcon := s.hideLoginIcon()
	if input.HideLoginIcon != nil {
		hideLoginIcon = *input.HideLoginIcon
	}
	if requireLogin && hideLoginIcon {
		return fmt.Errorf("%w: 整站仅登录可见时不能隐藏登录入口", ErrInvalidSetting)
	}
	return nil
}

func (s *Service) siteSetting(key, def string) string {
	if v := strings.TrimSpace(s.store.GetSetting(key, "")); v != "" {
		return v
	}
	return def
}

func (s *Service) siteBool(key string, def bool) bool {
	switch strings.ToLower(strings.TrimSpace(s.store.GetSetting(key, ""))) {
	case "1", "true":
		return true
	case "0", "false":
		return false
	default:
		return def
	}
}

func boolSetting(v bool) string {
	if v {
		return "1"
	}
	return "0"
}
