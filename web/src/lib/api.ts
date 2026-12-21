// Typed client for the single /api namespace (docs/API.md).

import { getCacheRequestHeaders } from './pwa-cache'

export type AuthState = 'guest' | 'admin'

export interface LinkDTO {
  id: number
  title: string
  url: string
  backupUrl: string | null
  description: string | null
  iconUrl: string | null
  iconPath?: string | null
  customIconUrl?: string | null
  categoryId: number
  categoryName?: string
  isPrivate: boolean
  openInNewTab: boolean | null
  skipCheck: boolean
  status: 'ok' | 'dead' | 'unknown'
  sort: number
  lastCheckedAt: number | null
}

export interface BatchCreateLinkResult {
  createdCount: number
  skippedCount: number
}

export interface CategoryDTO {
  id: number
  name: string
  iconUrl: string | null
  icon?: string | null
  description?: string | null
  sort: number
  isPrivate: boolean
  parentId?: number
  links: LinkDTO[]
}

export interface GroupDTO {
  id: number
  name: string
  iconUrl: string | null
  icon?: string | null
  description?: string | null
  sort: number
  isPrivate: boolean
  links: LinkDTO[]
  categories: CategoryDTO[]
}

export type CardDensity = 'loose' | 'comfortable' | 'compact' | 'dense'
export type SidebarWidth = 'narrow' | 'normal' | 'wide'
export type ContentWidth = 'narrow' | 'normal' | 'wide' | 'full'
export type DefaultTheme = 'system' | 'light' | 'dark'
export type LogoMode = 'text' | 'text_only' | 'image'
export type SubCategoryLayout = 'stack' | 'tabs'
export type CategoryInitialState = 'expanded' | 'collapsed'
export type MobileLayout = 'cards' | 'tiles'
export type MobileSearchPosition = 'top' | 'hero' | 'bare'

export interface SearchEngineDTO {
  name: string
  url: string
}

export interface SiteDTO {
  name: string
  subtitle: string
  description: string
  backgroundLight: string
  backgroundDark: string
  logoUrl: string | null
  logoMode: LogoMode
  logoText: string
  openInNewTab: boolean
  faviconServiceUrl?: string
  defaultTheme: DefaultTheme
  cardDensity: CardDensity
  sidebarWidth: SidebarWidth
  contentWidth: ContentWidth
  subCategoryLayout: SubCategoryLayout
  categoryInitialState: CategoryInitialState
  categoryAccordion: boolean
  hideCategoryIcons: boolean
  searchEnabled: boolean
  searchEngines: SearchEngineDTO[]
  searchEngine: number
  announcement: string
  footerText: string
  customCss: string
  customHeader: string
  customFooter: string
  requireLogin: boolean
  hideLoginIcon: boolean
  mobileLayout: MobileLayout
  mobileTileColumns: number
  mobileSearchEnabled: boolean
  mobileSearchPosition: MobileSearchPosition
  mobileAnnouncementEnabled: boolean
  mobileHiddenCategoryIds: number[]
}

// 公开基础站点设置；外观与自定义代码由 /api/home 及外观设置接口提供。
export interface BasicSiteSettingsDTO {
  name: string
  subtitle: string
  description: string
  faviconServiceUrl: string
  openInNewTab: boolean
  requireLogin: boolean
  hideLoginIcon: boolean
}

// 外观设置读模型：logoUrl 由已上传图片派生，只读。
export interface AppearanceSettingsDTO {
  defaultTheme: DefaultTheme
  logoMode: LogoMode
  logoText: string
  logoUrl: string | null
  cardDensity: CardDensity
  sidebarWidth: SidebarWidth
  contentWidth: ContentWidth
  subCategoryLayout: SubCategoryLayout
  categoryInitialState: CategoryInitialState
  categoryAccordion: boolean
  hideCategoryIcons: boolean
  backgroundLight: string
  backgroundDark: string
  searchEnabled: boolean
  searchEngines: SearchEngineDTO[]
  searchEngine: number
  announcement: string
  footerText: string
  customCss: string
  customHeader: string
  customFooter: string
  mobileLayout: MobileLayout
  mobileTileColumns: number
  mobileSearchEnabled: boolean
  mobileSearchPosition: MobileSearchPosition
  mobileAnnouncementEnabled: boolean
  mobileHiddenCategoryIds: number[]
}

export type AppearanceSettingsPatch = Partial<Omit<AppearanceSettingsDTO, 'logoUrl'>>

export interface SecuritySettingsDTO {
  sessionTtlHours: number
}

export interface FetchSettingsDTO {
  htmlUserAgent: string
  iconUserAgent: string
  healthUserAgent: string
  clientTimeoutMs: number
  metaTimeoutMs: number
  faviconTimeoutMs: number
  healthTimeoutMs: number
  htmlMaxBytes: number
  iconMaxBytes: number
  healthConcurrency: number
  privateAccess: 'none' | 'health' | 'all'
  checkInterval: string
  faviconAllowedDomains: string
  faviconFallbacks: string
  proxyUrl: string
  insecureSkipVerify: boolean
}

export interface IconRefDTO {
  kind: 'link' | 'category' | 'logo'
  id?: number
  name: string
}

export interface IconFileDTO {
  path: string
  url: string
  size: number
  kind: 'icon' | 'favicon'
  refs: IconRefDTO[]
}

export interface IconStorageDTO {
  files: number
  bytes: number
  orphanFiles: number
  orphanBytes: number
}

export interface IconOverviewDTO {
  items: IconFileDTO[]
  total: number
  page: number
  pageSize: number
  icons: IconStorageDTO
  faviconCache: IconStorageDTO
}

export interface IconListParams {
  page: number
  pageSize: number
  keyword: string
  kind: 'all' | 'icon' | 'favicon'
  usage: 'all' | 'orphan' | 'referenced'
}

export interface HomeResponse {
  site: SiteDTO
  groups: GroupDTO[]
}

export interface MeResponse {
  auth: AuthState
  authMethod?: string
  username?: string
  expiresAt?: number
}

export interface UpdateStatusDTO {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  comparable: boolean
  releaseUrl: string
  checkedAt: number
  error: string
}

export interface AboutDTO {
  version: string
  repoUrl?: string
  docsUrl?: string
  update: UpdateStatusDTO
}

export interface CheckItem {
  linkId: number
  title: string
  url: string
  categoryName: string
  status: 'ok' | 'dead' | 'unknown'
  httpStatus?: number | null
  latencyMs?: number | null
  errorType?: string | null
  checkedAt: number
}

export interface MetaResult {
  resolvedUrl: string
  host: string
  title: string
  description: string
  iconUrl?: string | null
  iconPath?: string | null
}

export interface CheckStatusResponse {
  running: boolean
  done: number
  total: number
  startedAt: number
}

export class ApiError extends Error {
  code: string
  field?: string
  status: number

  constructor(status: number, code: string, message: string, field?: string) {
    super(message)
    this.status = status
    this.code = code
    this.field = field
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // FormData must keep the browser-generated multipart boundary; only plain
  // bodies get the JSON content type.
  const isForm = init?.body instanceof FormData
  let res: Response
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      headers: {
        ...(init?.body && !isForm ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
      ...init,
    })
  } catch {
    throw new ApiError(0, 'network_error', '网络连接失败，请稍后重试')
  }

  if (res.status === 204) {
    return undefined as T
  }

  const text = await res.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      throw new ApiError(
        res.status,
        'invalid_response',
        res.status === 0 || !res.ok
          ? '服务暂时不可用，请稍后重试'
          : '服务返回了无效数据，请稍后重试',
      )
    }
  }

  if (!res.ok) {
    const detail = (data as { error?: { code?: string; message?: string; field?: string } } | null)?.error ?? {}
    throw new ApiError(
      res.status,
      detail.code ?? (res.status === 0 ? 'network_error' : 'unknown'),
      detail.message ?? (res.status === 0
        ? '网络连接失败，请稍后重试'
        : res.statusText || '请求失败，请稍后重试'),
      detail.field,
    )
  }
  return data as T
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) })

export const api = {
  me: () => request<MeResponse>('/api/me', { headers: getCacheRequestHeaders() }),

  login: (username: string, password: string) =>
    request<{ user: { username: string }; expiresAt: number }>('/api/login', {
      method: 'POST',
      ...json({ username, password }),
    }),

  logout: () => request<void>('/api/logout', { method: 'POST' }),

  home: () => request<HomeResponse>('/api/home', { headers: getCacheRequestHeaders() }),

  settings: () => request<{ site: BasicSiteSettingsDTO }>('/api/settings'),

  appearanceSettings: () => request<{ appearance: AppearanceSettingsDTO }>('/api/settings/appearance'),

  updateAppearanceSettings: (patch: AppearanceSettingsPatch) =>
    request<{ appearance: AppearanceSettingsDTO }>('/api/settings/appearance', { method: 'PATCH', ...json(patch) }),

  fetchSettings: () => request<{ fetch: FetchSettingsDTO }>('/api/settings/fetch'),

  updateFetchSettings: (patch: Partial<FetchSettingsDTO>) =>
    request<{ fetch: FetchSettingsDTO }>('/api/settings/fetch', { method: 'PATCH', ...json(patch) }),

  securitySettings: () => request<{ security: SecuritySettingsDTO }>('/api/settings/security'),

  updateSecuritySettings: (patch: Partial<SecuritySettingsDTO>) =>
    request<{ security: SecuritySettingsDTO }>('/api/settings/security', { method: 'PATCH', ...json(patch) }),

  adminCategories: () => request<{ groups: GroupDTO[] }>('/api/admin/categories'),

  adminLinks: () => request<{ items: LinkDTO[] }>('/api/admin/links'),

  about: () => request<AboutDTO>('/api/admin/about'),

  checkUpdate: () =>
    request<{ update: UpdateStatusDTO }>('/api/admin/about/check', { method: 'POST' }),

  updateSettings: (patch: Partial<{
    name: string
    subtitle: string
    description: string
    openInNewTab: boolean
    faviconServiceUrl: string
    requireLogin: boolean
    hideLoginIcon: boolean
  }>) => request<{ site: BasicSiteSettingsDTO }>('/api/settings', { method: 'PATCH', ...json(patch) }),

  createLink: (body: {
    categoryId: number
    title: string
    url: string
    backupUrl?: string | null
    description?: string | null
    iconPath?: string | null
    iconUrl?: string | null
    sort?: number
    isPrivate?: boolean
    openInNewTab?: boolean | null
    skipCheck?: boolean
  }) => request<LinkDTO>('/api/links', { method: 'POST', ...json(body) }),

  batchCreateLinks: (categoryId: number, links: { title: string; url: string }[]) =>
    request<BatchCreateLinkResult>('/api/links/batch-create', {
      method: 'POST',
      ...json({ categoryId, links }),
    }),

  updateLink: (id: number, body: Record<string, unknown>) =>
    request<LinkDTO>(`/api/links/${id}`, { method: 'PATCH', ...json(body) }),

  deleteLink: (id: number) => request<void>(`/api/links/${id}`, { method: 'DELETE' }),

  reorderLinks: (categoryId: number, ids: number[]) =>
    request<void>('/api/links/reorder', { method: 'POST', ...json({ categoryId, ids }) }),

  createCategory: (body: {
    name: string
    parentId?: number | null
    icon?: string | null
    sort?: number
    isPrivate?: boolean
    description?: string | null
  }) =>
    request<{ id: number; name: string }>('/api/categories', {
      method: 'POST',
      ...json(body),
    }),

  updateCategory: (
    id: number,
    body: {
      name?: string
      parentId?: number | null
      icon?: string | null
      sort?: number
      isPrivate?: boolean
      description?: string | null
    },
  ) =>
    request<{ id: number; name: string }>(`/api/categories/${id}`, {
      method: 'PATCH',
      ...json(body),
    }),

  deleteCategory: (id: number, links: 'delete' | 'move', moveToCategoryId?: number) => {
    const params = new URLSearchParams({ links })
    if (moveToCategoryId) params.set('moveToCategoryId', String(moveToCategoryId))
    return request<void>(`/api/categories/${id}?${params}`, { method: 'DELETE' })
  },

  updateAccount: (body: {
    currentPassword: string
    username?: string
    newPassword?: string
  }) => request<{ username: string; expiresAt?: number }>('/api/settings/account', { method: 'POST', ...json(body) }),

  batchDeleteLinks: (ids: number[]) =>
    request<{ deletedCount: number }>('/api/links/batch-delete', {
      method: 'POST',
      ...json({ ids }),
    }),

  batchMoveLinks: (ids: number[], categoryId: number) =>
    request<{ movedCount: number }>('/api/links/batch-move', {
      method: 'POST',
      ...json({ ids, categoryId }),
    }),

  getToken: () => request<{ token: string | null }>('/api/tokens'),

  createToken: () => request<{ token: string }>('/api/tokens', { method: 'POST' }),

  deleteToken: () => request<void>('/api/tokens', { method: 'DELETE' }),

  exportBackup: () => request<unknown>('/api/backup/export'),

  importBackup: (data: unknown, mode: 'merge' | 'overwrite' = 'merge') =>
    request<{ importedCategories: number; importedLinks: number }>(`/api/backup/import?mode=${mode}`, {
      method: 'POST',
      ...json(data),
    }),

  checkAll: () =>
    request<{ started: boolean; total: number }>('/api/links/check-all', { method: 'POST' }),

  checkLink: (id: number) => request<LinkDTO>(`/api/links/${id}/check`, { method: 'POST' }),

  getCheckStatus: () =>
    request<CheckStatusResponse>('/api/check/status'),

  listChecks: (params?: { status?: string; categoryId?: number; page?: number; pageSize?: number }) => {
    const sp = new URLSearchParams()
    if (params?.status) sp.set('status', params.status)
    if (params?.categoryId) sp.set('categoryId', String(params.categoryId))
    if (params?.page) sp.set('page', String(params.page))
    if (params?.pageSize) sp.set('pageSize', String(params.pageSize))
    const qs = sp.toString()
    return request<{ items: CheckItem[]; total: number; page: number; pageSize: number }>(
      qs ? `/api/checks?${qs}` : '/api/checks',
    )
  },

  fetchMeta: (url: string) =>
    request<MetaResult>('/api/meta', {
      method: 'POST',
      ...json({ url }),
    }),

  uploadLogo: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return request<{ logoUrl: string }>('/api/settings/logo', {
      method: 'POST',
      body: formData,
    })
  },

  removeLogo: () =>
    request<void>('/api/settings/logo', {
      method: 'DELETE',
    }),

  uploadLinkIcon: (id: number, file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return request<LinkDTO>(`/api/links/${id}/icon`, { method: 'POST', body: formData })
  },

  clearLinkIcon: (id: number) =>
    request<LinkDTO>(`/api/links/${id}/icon`, { method: 'DELETE' }),

  icons: (params: IconListParams) => {
    const q = new URLSearchParams({
      page: String(params.page),
      pageSize: String(params.pageSize),
      keyword: params.keyword,
      kind: params.kind,
      usage: params.usage,
    })
    return request<IconOverviewDTO>(`/api/admin/icons?${q.toString()}`)
  },

  deleteIcon: (path: string) =>
    request<{ removed: boolean; bytes: number }>(`/api/icons?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    }),

  purgeIcons: () => request<{ removed: number; bytes: number }>('/api/icons/purge', { method: 'POST' }),

  purgeFaviconCache: () =>
    request<{ removed: number; bytes: number }>('/api/icons/favicon-cache/purge', { method: 'POST' }),
}

export function iconPreviewUrl(path: string): string {
  return `/api/admin/icons/preview?path=${encodeURIComponent(path)}`
}
