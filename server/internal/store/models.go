package store

import "database/sql"

// Admin represents an administrator account row.
type Admin struct {
	ID           int64
	Username     string
	PasswordHash string
	CreatedAt    int64
	UpdatedAt    int64
}

// Category represents a navigation category row.
type Category struct {
	ID          int64
	Name        string
	IconPath    *string
	ParentID    *int64
	Sort        int64
	IsPrivate   bool
	Description *string
	CreatedAt   int64
	UpdatedAt   int64
}

// Link represents a bookmark link row.
type Link struct {
	ID            int64
	CategoryID    int64
	Title         string
	URL           string
	BackupURL     *string
	Description   *string
	IconPath      *string
	IconSource    *string
	IconURL       *string
	Sort          int64
	IsPrivate     bool
	OpenInNewTab  *bool // nil 表示跟随站点全局设置
	SkipCheck     bool
	LastStatus    string
	LastCheckedAt *int64
	Host          string
	CreatedAt     int64
	UpdatedAt     int64
}

func nilIfEmptyStr(s sql.NullString) *string {
	if !s.Valid || s.String == "" {
		return nil
	}
	v := s.String
	return &v
}

func nilIfZeroInt64(i sql.NullInt64) *int64 {
	if !i.Valid {
		return nil
	}
	v := i.Int64
	return &v
}

func nullableString(s *string) any {
	if s == nil || *s == "" {
		return nil
	}
	return *s
}

func nilIfNullBool(b sql.NullInt64) *bool {
	if !b.Valid {
		return nil
	}
	v := b.Int64 == 1
	return &v
}

func nullableBool(b *bool) any {
	if b == nil {
		return nil
	}
	if *b {
		return 1
	}
	return 0
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func nullableInt64(i *int64) any {
	if i == nil || *i <= 0 {
		return nil
	}
	return *i
}
