import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, type GroupDTO, type LinkDTO } from './api'
import {
  DEFAULT_MOBILE_TILE_COLUMNS,
  filterGroupsForMobile,
  flattenGroupLinks,
  mobileTileGridClass,
  resolveMobileDisplay,
} from './mobile'
import { initialGroupOpenState, mergeGroupOpenState, toggleGroupOpenState } from './category-expand'
import {
  canServeCachedData,
  collectPublicIconUrls,
  defaultCacheState,
  isCacheMetadataUsable,
  shouldCacheApiResponse,
  type CacheMetadata,
  type CacheState,
} from './cache-store'
import {
  BUILTIN_FAVICON_PRESETS,
  MAX_FAVICON_PRESETS,
  hasFaviconPreset,
  normalizeFaviconPreset,
  parseFaviconPresets,
} from './favicon-presets'
import {
  clearImageCache,
  IMAGE_LOAD_TIMEOUT_MS,
  isImageCached,
  isImageFailed,
  markImageCached,
  preloadImage,
} from './image-loader'
import {
  clearToasts,
  dismissToast,
  getToasts,
  notifyError,
  notifySuccess,
  subscribeToasts,
} from './toast'
import {
  extractDomain,
  formatFaviconUrl,
  hashHue,
  hostOf,
  initialOf,
  matchLink,
  resolveActiveSubCategory,
} from './utils'
import {
  clearPreferences,
  loadPreferences,
  parsePreferences,
  resolveAppearance,
  savePreference,
} from './preferences'
import {
  buildCategoryTree,
  defaultCollapsedCategoryIds,
  flattenCategoryTree,
  getVisibleCategoryRows,
} from './category-tree'
import { resolveTheme } from './theme'
import {
  BUILTIN_ICONS,
  FAVICON_ICONS,
  filterBuiltinIcons,
  filterFaviconIcons,
} from './builtin-icons'
import { BRAND_ICONS, filterBrandIcons } from './brand-icons'
import { categoryLinks, reorderGroupLinks } from './link-order'

describe('链接排序', () => {
  const makeLink = (id: number, categoryId: number): LinkDTO => ({
    id, categoryId, title: `链接 ${id}`, url: `https://example.com/${id}`,
    backupUrl: null, description: null, iconUrl: null, isPrivate: false,
    openInNewTab: null, skipCheck: false, status: 'unknown', sort: 10, lastCheckedAt: null,
  })
  const groups: GroupDTO[] = [{
    id: 1, name: '分组', iconUrl: null, sort: 10, isPrivate: false,
    links: [makeLink(1, 1), makeLink(2, 1), makeLink(3, 1)],
    categories: [{
      id: 2, name: '子分类', iconUrl: null, sort: 10, isPrivate: false,
      links: [makeLink(4, 2), makeLink(5, 2)],
    }],
  }]

  it('移动到目标位置并生成完整的分类顺序，不修改输入', () => {
    const next = reorderGroupLinks(groups, 1, 3)!
    expect(next.categoryId).toBe(1)
    expect(next.ids).toEqual([2, 3, 1])
    expect(next.groups[0].links.map((link) => link.sort)).toEqual([10, 20, 30])
    expect(groups[0].links.map((link) => link.id)).toEqual([1, 2, 3])
    expect(next.groups[0].categories[0]).toBe(groups[0].categories[0])
  })

  it('支持向前移动和二级分类，保留未展示的同分类链接', () => {
    expect(reorderGroupLinks(groups, 3, 1)?.ids).toEqual([3, 1, 2])
    const next = reorderGroupLinks(groups, 5, 4)!
    expect(next.ids).toEqual([5, 4])
    expect(next.groups[0].links).toBe(groups[0].links)
    expect(categoryLinks(next.groups, 2).map((link) => link.id)).toEqual([5, 4])
  })

  it('忽略跨分类、原地移动和不存在的链接', () => {
    expect(reorderGroupLinks(groups, 1, 4)).toBeNull()
    expect(reorderGroupLinks(groups, 1, 1)).toBeNull()
    expect(reorderGroupLinks(groups, 99, 1)).toBeNull()
    expect(reorderGroupLinks(groups, 1, 99)).toBeNull()
    expect(categoryLinks(groups, 99)).toEqual([])
  })
})

function htmlResponse(status: number, statusText: string) {
  return new Response('<!doctype html> <html> <h1>502 Bad Gateway</h1> </html>', {
    status,
    statusText,
    headers: { 'Content-Type': 'text/html' },
  })
}

describe('api 请求异常处理', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('服务返回 HTML 页面时不抛出 JSON 解析异常', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => htmlResponse(200, 'OK')))

    const error = await api.home().catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as Error).message).not.toContain('Unexpected token')
    expect((error as Error).message).not.toContain('<html>')
  })

  it('网关返回 HTML 错误页时给出可读错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => htmlResponse(502, 'Bad Gateway')))

    const error = await api.home().catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(502)
    expect((error as Error).message).not.toContain('Unexpected token')
  })

  it('网络请求失败时给出可读错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }))

    const error = await api.home().catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError)).toMatchObject({ status: 0, code: 'network_error' })
    expect((error as Error).message).toContain('网络连接失败')
  })

  it('正常 JSON 错误响应仍解析出业务错误码与消息', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: { code: 'bad_credentials', message: '用户名或密码错误' } }),
      { status: 401, statusText: 'Unauthorized', headers: { 'Content-Type': 'application/json' } },
    )))

    const error = await api.login('x', 'y').catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError)).toMatchObject({ status: 401, code: 'bad_credentials', message: '用户名或密码错误' })
  })
})

const now = 1_800_000_000_000

function metadata(overrides: Partial<CacheMetadata> = {}): CacheMetadata {
  return {
    scope: 'private',
    expiresAt: now + 60_000,
    epoch: 3,
    cachedAt: now - 1000,
    ...overrides,
  }
}

function state(overrides: Partial<CacheState> = {}): CacheState {
  return {
    scope: 'private',
    expiresAt: now + 60_000,
    epoch: 3,
    updatedAt: now - 1000,
    ...overrides,
  }
}

describe('PWA 缓存有效性', () => {
  it('允许未到期的私有缓存', () => {
    expect(canServeCachedData(metadata(), state(), now)).toBe(true)
  })

  it('会话到期后拒绝私有缓存', () => {
    const expired = metadata({ expiresAt: now })
    expect(isCacheMetadataUsable(expired, now)).toBe(false)
    expect(canServeCachedData(expired, state(), now)).toBe(false)
    expect(canServeCachedData(metadata(), state({ expiresAt: now }), now)).toBe(false)
  })

  it('退出或轮换 epoch 后拒绝私有缓存', () => {
    expect(canServeCachedData(metadata(), state({ scope: 'public' }), now)).toBe(false)
    expect(canServeCachedData(metadata(), state({ epoch: 4 }), now)).toBe(false)
  })

  it('公开缓存可跨会话使用且仍受有效期约束', () => {
    const publicMetadata = metadata({ scope: 'public', epoch: 0, expiresAt: now + 1 })
    expect(canServeCachedData(publicMetadata, state({ scope: 'public', epoch: 9 }), now)).toBe(true)
    expect(canServeCachedData({ ...publicMetadata, expiresAt: now }, state(), now)).toBe(false)
  })

  it('拒绝损坏或来源不明的缓存元数据', () => {
    expect(isCacheMetadataUsable(metadata({ cachedAt: 0 }), now)).toBe(false)
    expect(isCacheMetadataUsable(metadata({ epoch: -1 }), now)).toBe(false)
    expect(isCacheMetadataUsable(metadata({ expiresAt: Number.NaN }), now)).toBe(false)
    expect(defaultCacheState()).toEqual({ scope: 'public', expiresAt: 0, epoch: 0, updatedAt: 0 })
  })

  it('只缓存导航数据和私有身份', () => {
    expect(shouldCacheApiResponse('/api/home', 'public')).toBe(true)
    expect(shouldCacheApiResponse('/api/home', 'private')).toBe(true)
    expect(shouldCacheApiResponse('/api/me', 'private')).toBe(true)
    expect(shouldCacheApiResponse('/api/me', 'public')).toBe(false)
  })

  it('清理私有缓存时保留公开导航图标', () => {
    const urls = new Set<string>()
    collectPublicIconUrls({
      site: { logoUrl: '/icons/site.png' },
      groups: [{
        isPrivate: false,
        links: [
          { isPrivate: false, iconUrl: '/icons/public.png' },
          { isPrivate: true, iconUrl: '/icons/private.png' },
        ],
      }],
    }, urls)
    expect([...urls].sort()).toEqual(['/icons/public.png', '/icons/site.png'])
  })
})

describe('favicon presets', () => {
  it('归一化名称与地址并拒绝非法输入', () => {
    expect(normalizeFaviconPreset({ name: ' 测试 ', url: ' https://example.com/{domain} ' })).toEqual({
      name: '测试',
      url: 'https://example.com/{domain}',
    })
    expect(normalizeFaviconPreset({ name: '', url: 'https://example.com' })).toBeNull()
    expect(normalizeFaviconPreset({ name: '测试', url: ' ' })).toBeNull()
    expect(normalizeFaviconPreset({ name: 'a'.repeat(25), url: 'https://example.com' })).toBeNull()
    expect(normalizeFaviconPreset({ name: '测试', url: 'https://a.com\nhttps://b.com' })).toBeNull()
  })

  it('解析存储内容时跳过无效项与重复地址', () => {
    const raw = JSON.stringify([
      { name: 'A', url: 'https://a.com/{domain}' },
      null,
      { name: 1, url: 'https://bad.com' },
      { name: 'B', url: ' https://a.com/{domain} ' },
      { name: 'C', url: 'https://c.com/{domain}' },
    ])
    expect(parseFaviconPresets(raw)).toEqual([
      { name: 'A', url: 'https://a.com/{domain}' },
      { name: 'C', url: 'https://c.com/{domain}' },
    ])
    expect(parseFaviconPresets('{broken')).toEqual([])
    expect(parseFaviconPresets('{}')).toEqual([])
  })

  it('按数量上限截断预设列表', () => {
    const raw = JSON.stringify(
      Array.from({ length: MAX_FAVICON_PRESETS + 5 }, (_, index) => ({
        name: `预设${index}`,
        url: `https://example.com/${index}`,
      })),
    )
    expect(parseFaviconPresets(raw)).toHaveLength(MAX_FAVICON_PRESETS)
  })

  it('按地址判重时忽略大小写与首尾空格', () => {
    expect(hasFaviconPreset(BUILTIN_FAVICON_PRESETS, ' HTTPS://A.FAVICON.IM/{domain} ')).toBe(true)
    expect(hasFaviconPreset(BUILTIN_FAVICON_PRESETS, 'https://example.com')).toBe(false)
  })

  it('内置预设均有效且地址不重复', () => {
    const urls = BUILTIN_FAVICON_PRESETS.map((preset) => preset.url)
    expect(new Set(urls).size).toBe(urls.length)
    expect(BUILTIN_FAVICON_PRESETS.every((preset) => normalizeFaviconPreset(preset) !== null)).toBe(true)
  })
})

describe('image-loader', () => {
  beforeEach(() => {
    clearImageCache()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('correctly tracks cached image URLs', () => {
    expect(isImageCached('https://example.com/icon.png')).toBe(false)
    markImageCached('https://example.com/icon.png')
    expect(isImageCached('https://example.com/icon.png')).toBe(true)
    expect(isImageCached('https://example.com/other.jpg')).toBe(false)
  })

  it('rejects empty or blank URLs', async () => {
    await expect(preloadImage('')).rejects.toThrow('Empty image URL')
  })

  it('resolves immediately if already cached', async () => {
    markImageCached('https://example.com/cached.png')
    const result = await preloadImage('https://example.com/cached.png')
    expect(result).toBe('https://example.com/cached.png')
  })

  it('preloads and marks as cached in fallback environment', async () => {
    const url = 'https://example.com/new-icon.png'
    expect(isImageCached(url)).toBe(false)
    const result = await preloadImage(url)
    expect(result).toBe(url)
    expect(isImageCached(url)).toBe(true)
  })

  it('clears all cached URLs upon clearImageCache call', () => {
    markImageCached('https://example.com/1.png')
    markImageCached('https://example.com/2.png')
    expect(isImageCached('https://example.com/1.png')).toBe(true)
    clearImageCache()
    expect(isImageCached('https://example.com/1.png')).toBe(false)
    expect(isImageCached('https://example.com/2.png')).toBe(false)
  })

  it('rejects on timeout and skips repeated preloads for the failed URL', async () => {
    expect(IMAGE_LOAD_TIMEOUT_MS).toBe(30_000)
    vi.useFakeTimers()
    vi.stubGlobal('window', {})
    vi.stubGlobal(
      'Image',
      class {
        decoding = ''
        referrerPolicy = ''
        onload: (() => void) | null = null
        onerror: ((err: unknown) => void) | null = null
        set src(_value: string) {}
      }
    )

    const url = 'https://example.com/slow-icon.png'
    const pending = preloadImage(url, 1000)
    const assertion = expect(pending).rejects.toThrow('Image load timeout')
    await vi.advanceTimersByTimeAsync(1000)
    await assertion

    expect(isImageFailed(url)).toBe(true)
    await expect(preloadImage(url, 1000)).rejects.toThrow('previously failed')
  })
})

describe('操作提示', () => {
  beforeEach(() => {
    clearToasts()
  })

  it('发布成功与失败提示并通知订阅者', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToasts(listener)

    notifySuccess('链接已新建')
    notifyError(new Error('删除失败'), '删除链接失败')

    expect(getToasts()).toMatchObject([
      { kind: 'success', message: '链接已新建' },
      { kind: 'error', message: '删除失败' },
    ])
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    notifySuccess('不应收到')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('直接文案原样展示，未知错误展示兜底文案', () => {
    notifyError('请输入分类名称')
    notifyError({ code: 'unknown' }, '保存分类失败')
    expect(getToasts()).toMatchObject([
      { kind: 'error', message: '请输入分类名称' },
      { kind: 'error', message: '保存分类失败' },
    ])
  })

  it('提示最多保留最近的 4 条且可手动关闭', () => {
    for (let i = 0; i < 5; i += 1) notifySuccess(`提示 ${i}`)

    const items = getToasts()
    expect(items).toHaveLength(4)
    expect(items[0].message).toBe('提示 1')
    expect(items[3].message).toBe('提示 4')

    dismissToast(items[3].id)
    expect(getToasts()).toHaveLength(3)
  })
})

describe('extractDomain & formatFaviconUrl', () => {
  it('extracts domain correctly', () => {
    expect(extractDomain('https://www.amjun.com/index.html')).toBe('www.amjun.com')
    expect(extractDomain('http://baidu.com')).toBe('baidu.com')
    expect(extractDomain('v2ex.com/t/123')).toBe('v2ex.com')
    expect(extractDomain('http://nas.local:5000/panel')).toBe('nas.local:5000')
    expect(extractDomain('https://example.com:443/path')).toBe('example.com')
    expect(extractDomain('')).toBe('')
  })

  it('formats favicon URL using template', () => {
    expect(formatFaviconUrl('https://a.favicon.im/', 'https://www.amjun.com')).toBe('https://a.favicon.im/www.amjun.com')
    expect(formatFaviconUrl('https://a.favicon.im', 'https://www.amjun.com')).toBe('https://a.favicon.im/www.amjun.com')
    expect(formatFaviconUrl('https://nav.amjun.com/api/favicon/{domain}.png', 'https://www.amjun.com')).toBe('https://nav.amjun.com/api/favicon/www.amjun.com.png')
    expect(formatFaviconUrl('/api/favicon/{domain}.png', 'baidu.com')).toBe('/api/favicon/baidu.com.png')
    expect(formatFaviconUrl('/api/favicon/{domain}', 'http://nas.local:5000')).toBe('/api/favicon/nas.local:5000')
    expect(formatFaviconUrl('https://a.favicon.im/{domain}', 'http://nas.local:5000')).toBe('https://a.favicon.im/nas.local')
    expect(formatFaviconUrl('', 'https://www.amjun.com')).toBeNull()
    expect(formatFaviconUrl('https://a.favicon.im', '')).toBeNull()
  })
})

describe('initialOf', () => {
  it('returns the first character of a title', () => {
    expect(initialOf('GitHub')).toBe('G')
  })

  it('handles CJK titles by taking one code point', () => {
    expect(initialOf('微信')).toBe('微')
  })

  it('uppercases latin characters', () => {
    expect(initialOf('figma')).toBe('F')
  })

  it('falls back to ? for blank input', () => {
    expect(initialOf('   ')).toBe('?')
    expect(initialOf('')).toBe('?')
  })
})

describe('hostOf', () => {
  it('strips a leading www and returns the host', () => {
    expect(hostOf('https://www.github.com/foo')).toBe('github.com')
    expect(hostOf('https://news.ycombinator.com/')).toBe('news.ycombinator.com')
  })

  it('keeps subdomains other than www', () => {
    expect(hostOf('https://js.design')).toBe('js.design')
  })

  it('falls back to the raw input when the URL is invalid', () => {
    expect(hostOf('not a url')).toBe('not a url')
  })
})

describe('resolveActiveSubCategory', () => {
  const categories = [
    { id: 3, name: '开发环境' },
    { id: 5, name: '测试环境' },
  ]

  it('未指定时选中第一个二级分类', () => {
    expect(resolveActiveSubCategory(categories)?.id).toBe(3)
  })

  it('保留访客已切换的二级分类', () => {
    expect(resolveActiveSubCategory(categories, 5)?.id).toBe(5)
  })

  it('选中项失效或列表为空时回退第一个', () => {
    expect(resolveActiveSubCategory(categories, 99)?.id).toBe(3)
    expect(resolveActiveSubCategory([], 3)).toBeUndefined()
  })
})

describe('hashHue', () => {
  it('is deterministic and inside the hue range', () => {
    const a = hashHue('https://github.com')
    const b = hashHue('https://github.com')
    expect(a).toBe(b)
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(360)
  })

  it('differs for different inputs', () => {
    expect(hashHue('github.com')).not.toBe(hashHue('gitlab.com'))
  })
})

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key) },
    setItem: (key, value) => { values.set(key, String(value)) },
  }
}

describe('访客外观偏好', () => {
  const site = {
    cardDensity: 'comfortable' as const,
    mobileLayout: 'cards' as const,
    sidebarWidth: 'normal' as const,
    contentWidth: 'normal' as const,
    subCategoryLayout: 'stack' as const,
    categoryInitialState: 'expanded' as const,
    categoryAccordion: false,
    searchEnabled: true,
  }

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('解析本地内容时丢弃非对象与非法枚举值', () => {
    expect(parsePreferences(null)).toEqual({})
    expect(parsePreferences('{broken')).toEqual({})
    expect(parsePreferences('[]')).toEqual({})
    expect(parsePreferences(JSON.stringify({
      cardDensity: 'huge',
      mobileLayout: 'grid',
      sidebarWidth: 'huge',
      contentWidth: 'huge',
      subCategoryLayout: 'tabs',
      categoryInitialState: 'hidden',
      categoryAccordion: true,
      searchEnabled: 'yes',
    }))).toEqual({ subCategoryLayout: 'tabs', categoryAccordion: true })
    expect(parsePreferences(JSON.stringify({ searchEnabled: false }))).toEqual({ searchEnabled: false })
    expect(parsePreferences(JSON.stringify({ sidebarWidth: 'wide' }))).toEqual({ sidebarWidth: 'wide' })
    expect(parsePreferences(JSON.stringify({ contentWidth: 'wide' }))).toEqual({ contentWidth: 'wide' })
    expect(parsePreferences(JSON.stringify({ mobileLayout: 'tiles' }))).toEqual({ mobileLayout: 'tiles' })
  })

  it('宽松密度偏好可解析并覆盖站点默认', () => {
    expect(parsePreferences(JSON.stringify({ cardDensity: 'loose' }))).toEqual({ cardDensity: 'loose' })
    savePreference('cardDensity', 'loose')
    expect(resolveAppearance(site)).toEqual({ ...site, cardDensity: 'loose' })
  })

  it('覆盖项优先于站点默认，清除后回落默认', () => {
    expect(resolveAppearance(site)).toEqual(site)
    expect(savePreference('cardDensity', 'compact')).toEqual({ cardDensity: 'compact' })
    expect(resolveAppearance(site)).toEqual({ ...site, cardDensity: 'compact' })
    expect(savePreference('subCategoryLayout', 'tabs')).toEqual({
      cardDensity: 'compact',
      subCategoryLayout: 'tabs',
    })
    expect(savePreference('searchEnabled', false)).toEqual({
      cardDensity: 'compact',
      subCategoryLayout: 'tabs',
      searchEnabled: false,
    })
    expect(savePreference('categoryInitialState', 'collapsed')).toEqual({
      cardDensity: 'compact',
      subCategoryLayout: 'tabs',
      categoryInitialState: 'collapsed',
      searchEnabled: false,
    })
    expect(savePreference('categoryAccordion', true)).toEqual({
      cardDensity: 'compact',
      subCategoryLayout: 'tabs',
      categoryInitialState: 'collapsed',
      categoryAccordion: true,
      searchEnabled: false,
    })
    expect(resolveAppearance(site)).toEqual({
      cardDensity: 'compact',
      mobileLayout: 'cards',
      sidebarWidth: 'normal',
      contentWidth: 'normal',
      subCategoryLayout: 'tabs',
      categoryInitialState: 'collapsed',
      categoryAccordion: true,
      searchEnabled: false,
    })
    clearPreferences()
    expect(loadPreferences()).toEqual({})
    expect(resolveAppearance(site)).toEqual(site)
  })

  it('分类展开偏好可覆盖站点默认', () => {
    const collapsedSite = { ...site, categoryInitialState: 'collapsed' as const, categoryAccordion: true }
    expect(resolveAppearance(collapsedSite)).toEqual(collapsedSite)
    savePreference('categoryInitialState', 'expanded')
    savePreference('categoryAccordion', false)
    expect(resolveAppearance(collapsedSite)).toEqual({
      ...collapsedSite,
      categoryInitialState: 'expanded',
      categoryAccordion: false,
    })
  })

  it('展示模式偏好可覆盖站点默认', () => {
    expect(resolveAppearance(site).mobileLayout).toBe('cards')
    savePreference('mobileLayout', 'tiles')
    expect(resolveAppearance(site).mobileLayout).toBe('tiles')
    clearPreferences()
    expect(resolveAppearance(site).mobileLayout).toBe('cards')
  })

  it('侧栏宽度偏好可覆盖站点默认', () => {
    expect(resolveAppearance(site)).toEqual(site)
    savePreference('sidebarWidth', 'wide')
    expect(resolveAppearance(site)).toEqual({ ...site, sidebarWidth: 'wide' })
    savePreference('sidebarWidth', 'narrow')
    expect(resolveAppearance(site)).toEqual({ ...site, sidebarWidth: 'narrow' })
    clearPreferences()
    expect(resolveAppearance(site)).toEqual(site)
  })

  it('内容宽度偏好可覆盖站点默认', () => {
    expect(resolveAppearance(site)).toEqual(site)
    savePreference('contentWidth', 'full')
    expect(resolveAppearance(site)).toEqual({ ...site, contentWidth: 'full' })
    savePreference('contentWidth', 'narrow')
    expect(resolveAppearance(site)).toEqual({ ...site, contentWidth: 'narrow' })
    clearPreferences()
    expect(resolveAppearance(site)).toEqual(site)
  })

  it('存储不可用时回退空偏好且不抛错', () => {
    const denied = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') },
      removeItem: () => { throw new Error('denied') },
    }
    vi.stubGlobal('localStorage', denied)
    expect(loadPreferences()).toEqual({})
    expect(() => savePreference('cardDensity', 'dense')).not.toThrow()
    expect(() => clearPreferences()).not.toThrow()
  })
})

describe('主题默认值解析', () => {
  it('无本地覆盖时采用站点默认主题', () => {
    expect(resolveTheme({ siteDefault: 'dark', saved: null, prefersDark: false })).toBe('dark')
    expect(resolveTheme({ siteDefault: 'light', saved: null, prefersDark: true })).toBe('light')
  })

  it('站点默认跟随系统时按系统偏好解析', () => {
    expect(resolveTheme({ siteDefault: 'system', saved: null, prefersDark: true })).toBe('dark')
    expect(resolveTheme({ siteDefault: 'system', saved: null, prefersDark: false })).toBe('light')
  })

  it('站点默认缺失时回退系统偏好', () => {
    expect(resolveTheme({ siteDefault: null, saved: null, prefersDark: false })).toBe('light')
    expect(resolveTheme({ siteDefault: null, saved: null, prefersDark: true })).toBe('dark')
  })

  it('本地选择优先于站点默认', () => {
    expect(resolveTheme({ siteDefault: 'dark', saved: 'light', prefersDark: true })).toBe('light')
    expect(resolveTheme({ siteDefault: 'system', saved: 'dark', prefersDark: false })).toBe('dark')
  })
})

describe('分类树转换', () => {
  function group(id: number, name: string, categories: { id: number; name: string }[]) {
    return {
      id,
      name,
      iconUrl: null,
      sort: id,
      isPrivate: false,
      links: [],
      categories: categories.map((category) => ({
        ...category,
        iconUrl: null,
        sort: category.id,
        isPrivate: false,
        links: [],
      })),
    }
  }

  it('分组与子分类转换为递归节点', () => {
    const tree = buildCategoryTree([
      group(1, '开发工具', [{ id: 2, name: '开发' }, { id: 3, name: '设计' }]),
      group(4, '生活', []),
    ])

    expect(tree).toEqual([
      { id: 1, name: '开发工具', children: [{ id: 2, name: '开发' }, { id: 3, name: '设计' }] },
      { id: 4, name: '生活', children: [] },
    ])
  })

  it('展开后保留层级路径与父级引用', () => {
    const tree = buildCategoryTree([group(1, '开发工具', [{ id: 2, name: '开发' }])])

    expect(flattenCategoryTree(tree)).toEqual([
      { id: 1, name: '开发工具', label: '开发工具', level: 1, parentId: undefined },
      { id: 2, name: '开发', label: '开发工具 / 开发', level: 2, parentId: 1 },
    ])
  })

  it('支持更深层级并生成完整路径', () => {
    expect(flattenCategoryTree([
      { id: 1, name: 'A', children: [{ id: 2, name: 'B', children: [{ id: 3, name: 'C' }] }] },
    ]).map((item) => item.label)).toEqual(['A', 'A / B', 'A / B / C'])
  })

  it('默认只展开选中路径上的父节点', () => {
    const tree = buildCategoryTree([
      group(1, '开发工具', [{ id: 2, name: '开发' }]),
      group(4, '生活', [{ id: 5, name: '阅读' }]),
    ])

    expect([...defaultCollapsedCategoryIds(tree, 2)]).toEqual([4])
    expect([...defaultCollapsedCategoryIds(tree, 1)]).toEqual([1, 4])
    expect([...defaultCollapsedCategoryIds(tree, 0)]).toEqual([1, 4])
  })

  it('折叠父节点时隐藏其整棵子树', () => {
    const tree: Parameters<typeof getVisibleCategoryRows>[0] = [
      { id: 1, name: '开发工具', children: [{ id: 2, name: '开发', children: [{ id: 3, name: '前端' }] }] },
      { id: 4, name: '生活' },
    ]

    const rows = getVisibleCategoryRows(tree, new Set([1]))
    expect(rows.map((row) => row.name)).toEqual(['开发工具', '生活'])

    const expanded = getVisibleCategoryRows(tree, new Set())
    expect(expanded.map((row) => row.level)).toEqual([1, 2, 3, 1])
    expect(expanded[2].parentKey).toBe('2')
  })

  it('全部分类作为独立首行', () => {
    const rows = getVisibleCategoryRows([{ id: 1, name: '开发工具' }], new Set(), {
      allowAll: true,
      placeholder: '全部分类',
    })

    expect(rows[0]).toMatchObject({ key: 'all', id: 'all', name: '全部分类' })
    expect(rows[1].name).toBe('开发工具')
  })
})

describe('侧边栏分类展开状态', () => {
  function group(id: number, categories: number[]): GroupDTO {
    return {
      id,
      name: `分组${id}`,
      iconUrl: null,
      sort: id,
      isPrivate: false,
      links: [],
      categories: categories.map((categoryId) => ({
        id: categoryId,
        name: `子分类${categoryId}`,
        iconUrl: null,
        sort: categoryId,
        isPrivate: false,
        links: [],
      })),
    }
  }

  const groups = [group(1, [11]), group(2, [21]), group(3, [])]

  it('按配置初始化分组展开状态', () => {
    expect(initialGroupOpenState(groups, 'expanded')).toEqual({ 1: true, 2: true })
    expect(initialGroupOpenState(groups, 'collapsed')).toEqual({})
  })

  it('数据刷新时补齐新增分组并保留手动调整', () => {
    expect(mergeGroupOpenState({ 1: false }, groups, 'expanded')).toEqual({ 1: false, 2: true })
    expect(mergeGroupOpenState({ 1: true }, groups, 'collapsed')).toEqual({ 1: true })
  })

  it('普通切换仅改变当前分组', () => {
    expect(toggleGroupOpenState({ 1: true, 2: false }, 2, groups, false)).toEqual({ 1: true, 2: true })
    expect(toggleGroupOpenState({ 1: true, 2: true }, 2, groups, false)).toEqual({ 1: true, 2: false })
  })

  it('手风琴模式展开时收缩其他分组，收缩时互不影响', () => {
    expect(toggleGroupOpenState({ 1: true, 2: false }, 2, groups, true)).toEqual({ 1: false, 2: true })
    expect(toggleGroupOpenState({ 1: false, 2: true }, 2, groups, true)).toEqual({ 1: false, 2: false })
  })
})

describe('matchLink', () => {
  const link = {
    title: 'GitHub',
    url: 'https://www.github.com/explore',
    description: '代码托管平台',
  }

  it('匹配标题、地址、主机名与描述', () => {
    expect(matchLink(link, 'github')).toBe(true)
    expect(matchLink(link, 'explore')).toBe(true)
    expect(matchLink(link, '代码')).toBe(true)
    // 主机名忽略 www 前缀
    expect(matchLink({ ...link, url: 'https://www.Example.com' }, 'example')).toBe(true)
  })

  it('检索词为空时视为全部命中', () => {
    expect(matchLink(link, '')).toBe(true)
  })

  it('无命中返回 false，描述缺失不报错', () => {
    expect(matchLink(link, 'zzz')).toBe(false)
    expect(matchLink({ title: 'A', url: 'https://a.test' }, 'zzz')).toBe(false)
  })

  it('非法地址仍按原始文本匹配', () => {
    expect(matchLink({ title: '内网', url: 'not-a-url' }, 'not-a-url')).toBe(true)
  })
})

describe('移动端展示配置', () => {
  function makeGroup(id: number, categoryIds: number[]): GroupDTO {
    return {
      id,
      name: `分组 ${id}`,
      iconUrl: null,
      sort: id,
      isPrivate: false,
      links: [],
      categories: categoryIds.map((categoryId) => ({
        id: categoryId,
        name: `分类 ${categoryId}`,
        iconUrl: null,
        sort: categoryId,
        isPrivate: false,
        links: [],
      })),
    }
  }

  function makeLink(id: number): LinkDTO {
    return {
      id,
      title: `链接 ${id}`,
      url: `https://example.com/${id}`,
      backupUrl: null,
      description: null,
      iconUrl: null,
      categoryId: 0,
      isPrivate: false,
      openInNewTab: null,
      skipCheck: false,
      status: 'ok',
      sort: id,
      lastCheckedAt: null,
    }
  }

  it('缺省配置回退为卡片列表、五列、顶部搜索栏且不展示公告', () => {
    expect(resolveMobileDisplay(undefined)).toEqual({
      layout: 'cards',
      tileColumns: DEFAULT_MOBILE_TILE_COLUMNS,
      searchEnabled: true,
      searchPosition: 'hero',
      announcementEnabled: false,
      hiddenCategoryIds: [],
    })
  })

  it('丢弃非法枚举、越界列数与非正整数分类 ID', () => {
    const display = resolveMobileDisplay({
      mobileLayout: 'grid',
      mobileTileColumns: 6,
      mobileSearchEnabled: 'yes' as unknown as boolean,
      mobileSearchPosition: 'middle',
      mobileHiddenCategoryIds: [1, 0, -2, 1.5, 3],
    })

    expect(display.layout).toBe('cards')
    expect(display.tileColumns).toBe(DEFAULT_MOBILE_TILE_COLUMNS)
    expect(display.searchEnabled).toBe(true)
    expect(display.searchPosition).toBe('hero')
    expect(display.hiddenCategoryIds).toEqual([1, 3])
  })

  it('解析图标网格、搜索栏与公告开关', () => {
    const display = resolveMobileDisplay({
      mobileLayout: 'tiles',
      mobileTileColumns: 4,
      mobileSearchEnabled: false,
      mobileSearchPosition: 'bare',
      mobileAnnouncementEnabled: true,
    })

    expect(display.layout).toBe('tiles')
    expect(display.tileColumns).toBe(4)
    expect(display.searchEnabled).toBe(false)
    expect(display.searchPosition).toBe('bare')
    expect(display.announcementEnabled).toBe(true)
  })

  it('父级分类隐藏时连带移除其下二级分类', () => {
    const groups = [makeGroup(1, [2, 3]), makeGroup(4, [5])]

    expect(filterGroupsForMobile(groups, [1]).map((group) => group.id)).toEqual([4])
  })

  it('仅隐藏指定二级分类时保留同组其他分类', () => {
    const groups = [makeGroup(1, [2, 3])]
    const filtered = filterGroupsForMobile(groups, [2])

    expect(filtered[0].categories.map((category) => category.id)).toEqual([3])
    // 未被裁剪的分组保持原引用，避免无谓重渲染。
    expect(filterGroupsForMobile(groups, [])[0]).toBe(groups[0])
  })

  it('列数映射到网格类名并对越界值回退', () => {
    expect(mobileTileGridClass(4)).toBe('grid-cols-4')
    expect(mobileTileGridClass(5)).toBe('grid-cols-5')
    expect(mobileTileGridClass(9)).toBe('grid-cols-5')
  })

  it('图标模式按分组顺序拍平直属链接与二级分类链接', () => {
    const groups = [makeGroup(1, [2, 3]), makeGroup(4, [])]
    groups[0].links = [makeLink(10), makeLink(11)]
    groups[0].categories[0].links = [makeLink(20)]
    groups[0].categories[1].links = [makeLink(30)]
    groups[1].links = [makeLink(40)]

    expect(flattenGroupLinks(groups).map((link) => link.id)).toEqual([10, 11, 20, 30, 40])
  })

  it('空分类与空分组不产生占位项', () => {
    expect(flattenGroupLinks([makeGroup(1, [2]), makeGroup(3, [])])).toEqual([])
  })
})

describe('内置图标筛选', () => {
  it('无关键词时返回全部内置图标且路径唯一', () => {
    expect(filterBuiltinIcons('')).toHaveLength(BUILTIN_ICONS.length)
    expect(new Set(BUILTIN_ICONS.map((icon) => icon.path)).size).toBe(BUILTIN_ICONS.length)
  })

  it('按中文名、英文名或路径匹配', () => {
    expect(filterBuiltinIcons('音乐').map((icon) => icon.path)).toContain('/builtin-icons/music.svg')
    expect(filterBuiltinIcons('CODE').map((icon) => icon.path)).toContain('/builtin-icons/code.svg')
    expect(filterBuiltinIcons('/builtin-icons/code.svg')).toHaveLength(1)
  })

  it('忽略首尾空格且无匹配返回空', () => {
    expect(filterBuiltinIcons('  AI  ').map((icon) => icon.name)).toContain('AI')
    expect(filterBuiltinIcons('不存在的图标')).toEqual([])
  })
})

describe('Favicon 图标筛选', () => {
  it('无关键词时返回全部 Favicon 图标且路径唯一', () => {
    expect(filterFaviconIcons('')).toHaveLength(FAVICON_ICONS.length)
    expect(new Set(FAVICON_ICONS.map((icon) => icon.path)).size).toBe(FAVICON_ICONS.length)
  })

  it('与内置图标共用目录并以 fill- 区分', () => {
    expect(FAVICON_ICONS.every((icon) => icon.path.startsWith('/builtin-icons/fill-'))).toBe(true)
    expect(BUILTIN_ICONS.every((icon) => icon.path.startsWith('/builtin-icons/') && !icon.path.includes('/fill-'))).toBe(true)
  })

  it('按名称或关键词匹配', () => {
    expect(filterFaviconIcons('音乐').map((icon) => icon.path)).toContain('/builtin-icons/fill-music.svg')
    expect(filterFaviconIcons('GLOBE').map((icon) => icon.path)).toContain('/builtin-icons/fill-globe.svg')
    expect(filterFaviconIcons('/builtin-icons/fill-mail.svg')).toHaveLength(1)
    expect(filterFaviconIcons('不存在的图标')).toEqual([])
  })
})

describe('互联网品牌图标', () => {
  it('无关键词时返回全部品牌图标且路径唯一', () => {
    expect(filterBrandIcons('')).toHaveLength(BRAND_ICONS.length)
    expect(new Set(BRAND_ICONS.map((icon) => icon.path)).size).toBe(BRAND_ICONS.length)
  })

  it('使用独立路径前缀', () => {
    expect(BRAND_ICONS.every((icon) => icon.path.startsWith('/builtin-icons/brand-'))).toBe(true)
  })

  it('按品牌名或中文别名匹配', () => {
    expect(filterBrandIcons('GITHUB').map((icon) => icon.path)).toContain('/builtin-icons/brand-github.svg')
    expect(filterBrandIcons('谷歌').map((icon) => icon.path)).toContain('/builtin-icons/brand-google.svg')
    expect(filterBrandIcons('/builtin-icons/brand-github.svg')).toHaveLength(1)
  })
})
