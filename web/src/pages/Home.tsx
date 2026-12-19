import { useState, useMemo, useRef, useEffect, useCallback } from 'react'
import { Link, Navigate } from 'react-router-dom'
import QRCode from 'qrcode'
import {
  useHome,
  useMe,
  useSettings,
  useInvalidateNavigationData,
  useRefreshNavigationData,
} from '@/lib/query'
import {
  ApiError,
  api,
  type CardDensity,
  type CategoryDTO,
  type CategoryInitialState,
  type ContentWidth,
  type GroupDTO,
  type LinkDTO,
  type MobileLayout,
  type SidebarWidth,
  type SiteDTO,
  type SubCategoryLayout,
} from '@/lib/api'
import { notifyError, notifySuccess } from '@/lib/toast'
import { signOut } from '@/lib/session'
import { buildCategoryTree } from '@/lib/category-tree'
import { initialGroupOpenState, mergeGroupOpenState, toggleGroupOpenState } from '@/lib/category-expand'
import { AnnouncementBar } from '@/components/AnnouncementBar'
import { LinkCard } from '@/components/LinkCard'
import { useLinkReorder } from '@/hooks/useLinkReorder'
import { CategoryIcon } from '@/components/CategoryIcon'
import { CategoryContextMenu } from '@/components/CategoryContextMenu'
import { CategoryDialog, type CategoryDialogData } from '@/components/admin/CategoryDialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { useCopyFeedback } from '@/hooks/useCopyFeedback'
import { SiteBrand } from '@/components/SiteBrand'
import { LoginDialog } from '@/components/login-dialog'
import { LinkDialog } from '@/components/LinkDialog'
import { AddDialog } from '@/components/AddDialog'
import { clearPreferences, loadPreferences, resolveAppearance, savePreference, type VisitorPreferences } from '@/lib/preferences'
import { applyTheme, getTheme, readSavedTheme, resetTheme, resolveTheme, type Theme } from '@/lib/theme'
import { matchLink, resolveActiveSubCategory } from '@/lib/utils'
import {
  filterGroupsForMobile,
  flattenGroupLinks,
  mobileTileGridClass,
  resolveMobileDisplay,
} from '@/lib/mobile'
import { useIsMobile } from '@/hooks/use-mobile'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { AppearanceMenu } from '@/components/AppearanceMenu'
import {
  Search,
  X,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Settings,
  Plus,
  ArrowUp,
  User,
  LogOut,
  Menu,
  Download,
  Copy,
  Check,
  AlertTriangle,
  ExternalLink,
} from 'lucide-react'

// 卡片排列映射到各断点列数与间距；移动端列数在图标网格模式下由站点设置覆盖。
const CARD_GRID: Record<SiteDTO['cardDensity'], { mobile: string; sm: string; wide: string; gap: string }> = {
  loose: {
    mobile: 'grid-cols-1',
    sm: '',
    wide: 'md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4',
    gap: 'gap-4',
  },
  comfortable: {
    mobile: 'grid-cols-1',
    sm: 'sm:grid-cols-2',
    wide: 'md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5',
    gap: 'gap-3.5',
  },
  compact: {
    mobile: 'grid-cols-2',
    sm: 'sm:grid-cols-3',
    wide: 'md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6',
    gap: 'gap-3',
  },
  dense: {
    mobile: 'grid-cols-2',
    sm: 'sm:grid-cols-4',
    wide: 'md:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7',
    gap: 'gap-2.5',
  },
}

// 侧边栏宽度映射到侧栏与主内容区的响应式类名。
const SIDEBAR_WIDTH: Record<SiteDTO['sidebarWidth'], { aside: string; main: string }> = {
  narrow: { aside: 'w-50', main: 'md:ml-50' },
  normal: { aside: 'w-55', main: 'md:ml-55' },
  wide: { aside: 'w-65', main: 'md:ml-65' },
}

// 内容宽度映射到主体容器的最大宽度类名。
const CONTENT_WIDTH: Record<SiteDTO['contentWidth'], string> = {
  narrow: 'max-w-5xl',
  normal: 'max-w-6xl',
  wide: 'max-w-7xl',
  full: 'max-w-none',
}

export function HomePage() {
  const { data, isLoading, error, refetch, isFetching } = useHome()
  const { data: me } = useMe()
  const { data: siteSettings } = useSettings()
  const invalidate = useInvalidateNavigationData()
  const refreshData = useRefreshNavigationData()
  const isAdmin = me?.auth === 'admin'
  const linkReorder = useLinkReorder(data?.groups ?? [], isAdmin, invalidate)

  // 站内搜索固定在首位，其后为管理端配置的外部搜索引擎。
  const searchEngines = useMemo(
    () => [
      { id: 'local', name: '站内', url: '' },
      ...(data?.site.searchEngines ?? []).map((engine, index) => ({
        id: `engine-${index}`,
        name: engine.name,
        url: engine.url,
      })),
    ],
    [data?.site.searchEngines],
  )

  const [keyword, setKeyword] = useState('')
  const [engineIndex, setEngineIndex] = useState(0)
  const [showEngineDropdown, setShowEngineDropdown] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const engineDropdownRef = useRef<HTMLDivElement>(null)

  const [activeId, setActiveId] = useState<string>('')
  const [openGroupIds, setOpenGroupIds] = useState<Record<number, boolean>>({})
  const [activeSubIds, setActiveSubIds] = useState<Record<number, number>>({})
  const [sidebarOpen, setSidebarOpen] = useState(false)

  const [theme, setThemeState] = useState<Theme>(getTheme())
  const [preferences, setPreferences] = useState<VisitorPreferences>(() => loadPreferences())
  const [refreshing, setRefreshing] = useState(false)
  const [showScrollTop, setShowScrollTop] = useState(false)

  const appearance = data ? resolveAppearance(data.site, preferences) : null
  const categoryInitialState: CategoryInitialState = appearance?.categoryInitialState ?? 'expanded'
  const categoryAccordion = appearance?.categoryAccordion ?? false

  // 移动端展示配置仅在小屏生效，桌面端始终按站点全量数据渲染。
  const isMobile = useIsMobile()
  const mobileDisplay = useMemo(() => resolveMobileDisplay(data?.site), [data?.site])
  // 小屏展示模式由访客偏好覆盖站点默认；图标网格不分分类连续平铺。
  const activeMobileLayout = appearance?.mobileLayout ?? mobileDisplay.layout
  const tileMode = isMobile && activeMobileLayout === 'tiles'
  const displayGroups = useMemo(
    () =>
      isMobile
        ? filterGroupsForMobile(linkReorder.groups, mobileDisplay.hiddenCategoryIds)
        : linkReorder.groups,
    [linkReorder.groups, isMobile, mobileDisplay.hiddenCategoryIds],
  )

  useEffect(() => {
    const siteDefault = data?.site.defaultTheme
    if (!siteDefault) return
    const next = resolveTheme({
      siteDefault,
      saved: readSavedTheme(),
      prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    })
    applyTheme(next, false)
    setThemeState(next)
  }, [data?.site.defaultTheme])

  const [loginOpen, setLoginOpen] = useState(false)

  const [qrModal, setQrModal] = useState<{ open: boolean; url: string; title: string }>({
    open: false,
    url: '',
    title: '',
  })
  const qrCopy = useCopyFeedback()
  const confirm = useConfirm()
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null)

  // 弹窗内容由 Portal 延迟挂载，用回调 ref 在 canvas 真正挂载后再绘制。
  const attachQrCanvas = useCallback(
    (node: HTMLCanvasElement | null) => {
      qrCanvasRef.current = node
      if (!node || !qrModal.url) return
      QRCode.toCanvas(
        node,
        qrModal.url,
        {
          width: 200,
          margin: 2,
          color: { dark: '#000000', light: '#ffffff' },
        },
        (err) => {
          if (err) console.error('二维码生成失败', err)
        },
      )
    },
    [qrModal.url],
  )

  const [addOpen, setAddOpen] = useState(false)

  const [linkDialog, setLinkDialog] = useState<{
    open: boolean
    link?: LinkDTO | null
    defaultCategoryId?: number
  }>({ open: false })

  const [categoryDialog, setCategoryDialog] = useState<{
    open: boolean
    category?: CategoryDialogData | null
    defaultParentId?: number
    hasChildren?: boolean
  }>({ open: false })

  const [deletingCategory, setDeletingCategory] = useState<{ id: number; name: string } | null>(null)
  const [deleteCategoryMode, setDeleteCategoryMode] = useState<'delete' | 'move'>('delete')
  const [moveTargetCatId, setMoveTargetCatId] = useState<number | undefined>(undefined)
  const [isDeletingCat, setIsDeletingCat] = useState(false)

  const handleOpenAll = async (categoryName: string, links: LinkDTO[]) => {
    if (!links || links.length === 0) return
    const ok = await confirm({
      title: '批量打开链接',
      description: `即将在新标签页打开分类“${categoryName}”下的 ${links.length} 个链接。若浏览器拦截弹窗，请在地址栏允许弹出窗口。`,
      confirmText: '确认打开',
    })
    if (!ok) return
    for (const l of links) {
      if (l.url) {
        window.open(l.url, '_blank', 'noopener,noreferrer')
      }
    }
  }

  // 首次拿到站点配置后应用默认搜索引擎，后续刷新不覆盖用户选择。
  const engineInitRef = useRef(false)
  useEffect(() => {
    if (!data || engineInitRef.current) return
    engineInitRef.current = true
    const preferred = data.site.searchEngine
    setEngineIndex(preferred >= 0 && preferred < searchEngines.length ? preferred : 0)
  }, [data, searchEngines.length])

  // 按站点配置初始化侧边栏展开状态；配置变更时重新应用，数据刷新时保留访客手动调整。
  const expandModeRef = useRef<CategoryInitialState | null>(null)
  useEffect(() => {
    if (!data?.groups) return
    const initial = initialGroupOpenState(data.groups, categoryInitialState)
    if (expandModeRef.current !== categoryInitialState) {
      expandModeRef.current = categoryInitialState
      setOpenGroupIds(initial)
      return
    }
    setOpenGroupIds((prev) => mergeGroupOpenState(prev, data.groups, categoryInitialState))
  }, [data?.groups, categoryInitialState])

  // 快捷键支持：按 '/' 或 'F1' 聚焦搜索
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const isInputActive = ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)
      if ((e.key === 'F1' || e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) && !isInputActive) {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      } else if (e.key === 'Escape' && document.activeElement === searchInputRef.current) {
        setKeyword('')
        searchInputRef.current?.blur()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // 监听滚动以显示回到顶部
  useEffect(() => {
    function handleScroll() {
      setShowScrollTop(window.scrollY > 300)
    }

    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  // 点击外部关闭搜索引擎选择框
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (engineDropdownRef.current && !engineDropdownRef.current.contains(e.target as Node)) {
        setShowEngineDropdown(false)
      }
    }
    window.addEventListener('mousedown', handleClickOutside)
    return () => window.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // 二级分类到一级分类的映射，供标签页模式下侧边栏跳转定位。
  const subGroupMap = useMemo(() => {
    const map = new Map<number, number>()
    data?.groups.forEach((g) => g.categories.forEach((c) => map.set(c.id, g.id)))
    return map
  }, [data?.groups])

  // 展开所有分类选项用于表单下拉 (扁平化)
  const { flatCategoryOptions, rootGroups } = useMemo(() => {
    const flat: { id: number; name: string }[] = []
    const roots: { id: number; name: string }[] = []
    if (data?.groups) {
      for (const g of data.groups) {
        roots.push({ id: g.id, name: g.name })
        flat.push({ id: g.id, name: g.name })
        for (const c of g.categories || []) {
          flat.push({ id: c.id, name: `${g.name} / ${c.name}` })
        }
      }
    }
    return { flatCategoryOptions: flat, rootGroups: roots }
  }, [data?.groups])

  const categoryTree = useMemo(
    () => buildCategoryTree(data?.groups ?? []),
    [data?.groups],
  )

  const debouncedKeyword = useDebouncedValue(keyword)

  const { filteredGroups, totalMatched } = useMemo(() => {
    const q = debouncedKeyword.trim().toLowerCase()
    if (!q) {
      const count = displayGroups.reduce((acc, g) => {
        return acc + g.links.length + g.categories.reduce((cAcc, c) => cAcc + c.links.length, 0)
      }, 0)
      return { filteredGroups: displayGroups, totalMatched: count }
    }

    let matchCount = 0
    const groups: GroupDTO[] = []

    for (const group of displayGroups) {
      // 分组名命中时，其下全部链接与子分类整体保留。
      const groupNameMatch = group.name.toLowerCase().includes(q)
      const hit = (l: LinkDTO) => groupNameMatch || matchLink(l, q)

      const matchedDirectLinks = group.links.filter(hit)

      const matchedCategories: CategoryDTO[] = []
      for (const cat of group.categories) {
        const catNameMatch = groupNameMatch || cat.name.toLowerCase().includes(q)
        const matchedCatLinks = cat.links.filter((l) => catNameMatch || matchLink(l, q))
        if (matchedCatLinks.length > 0) {
          matchCount += matchedCatLinks.length
          matchedCategories.push({ ...cat, links: matchedCatLinks })
        }
      }

      matchCount += matchedDirectLinks.length
      if (matchedDirectLinks.length > 0 || matchedCategories.length > 0) {
        groups.push({ ...group, links: matchedDirectLinks, categories: matchedCategories })
      }
    }

    return { filteredGroups: groups, totalMatched: matchCount }
  }, [displayGroups, debouncedKeyword])

  // 图标模式下按站点列数连续平铺全部可见链接，不再按分类分组。
  const tileLinks = useMemo(
    () => (tileMode ? flattenGroupLinks(filteredGroups) : []),
    [tileMode, filteredGroups],
  )

  // 标签页模式下二级分类折叠为标签；检索时恢复堆叠以展示全部命中项。
  const tabsLayout = appearance?.subCategoryLayout === 'tabs' && !debouncedKeyword.trim()

  // 当前选中的二级分类，缺省取第一个。
  const activeSubOf = (group: GroupDTO) => resolveActiveSubCategory(group.categories, activeSubIds[group.id])

  // 默认高亮首个可展示的二级分类；无二级分类时不设置高亮，避免一级目录默认高亮。
  useEffect(() => {
    if (activeId || !displayGroups.length) return
    const firstGroup = displayGroups[0]
    const firstSub = tabsLayout
      ? firstGroup.categories[0]
      : firstGroup.categories.find((c) => c.links.length > 0)
    if (firstSub) setActiveId(`cat-${firstSub.id}`)
  }, [activeId, displayGroups, tabsLayout])

  const scrollToCategory = (targetId: string) => {
    setSidebarOpen(false)
    let scrollTarget = targetId
    const subId = targetId.startsWith('cat-') ? Number(targetId.slice(4)) : 0
    const groupId = subId ? subGroupMap.get(subId) : undefined
    if (subId && groupId) {
      setActiveSubIds((prev) => ({ ...prev, [groupId]: subId }))
      if (tabsLayout) scrollTarget = `group-${groupId}`
    }
    setActiveId(targetId)
    document.getElementById(scrollTarget)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const handleSearchSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    const trimmed = keyword.trim()
    const currentEngine = searchEngines[engineIndex] ?? searchEngines[0]

    if (currentEngine.id !== 'local' && trimmed) {
      window.open(currentEngine.url + encodeURIComponent(trimmed), '_blank')
    } else {
      searchInputRef.current?.focus()
    }
  }

  const handleThemeChange = (value: Theme) => {
    applyTheme(value)
    setThemeState(value)
  }

  const handleCardDensityChange = (value: CardDensity) => {
    setPreferences(savePreference('cardDensity', value))
  }

  const handleMobileLayoutChange = (value: MobileLayout) => {
    setPreferences(savePreference('mobileLayout', value))
  }

  const handleSidebarWidthChange = (value: SidebarWidth) => {
    setPreferences(savePreference('sidebarWidth', value))
  }

  const handleContentWidthChange = (value: ContentWidth) => {
    setPreferences(savePreference('contentWidth', value))
  }

  const handleSubCategoryLayoutChange = (value: SubCategoryLayout) => {
    setPreferences(savePreference('subCategoryLayout', value))
  }

  const handleCategoryInitialStateChange = (value: CategoryInitialState) => {
    setPreferences(savePreference('categoryInitialState', value))
  }

  const handleCategoryAccordionChange = (value: boolean) => {
    setPreferences(savePreference('categoryAccordion', value))
  }

  const handleSearchEnabledChange = (value: boolean) => {
    if (!value) setKeyword('')
    setPreferences(savePreference('searchEnabled', value))
  }

  const handleResetAppearance = () => {
    resetTheme()
    clearPreferences()
    setPreferences({})
    const next = resolveTheme({
      siteDefault: data?.site.defaultTheme,
      saved: null,
      prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    })
    applyTheme(next, false)
    setThemeState(next)
  }

  // 刷新导航数据：保留离线缓存，由 Service Worker 后台校验更新
  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await refreshData()
      notifySuccess('导航数据已刷新')
    } catch (err) {
      notifyError(err, '刷新失败，请重试')
    } finally {
      setRefreshing(false)
    }
  }

  const toggleGroup = (groupId: number) => {
    setOpenGroupIds((prev) => toggleGroupOpenState(prev, groupId, data?.groups ?? [], categoryAccordion))
  }

  const openCreateLinkModal = (defaultCatId?: number) => {
    setLinkDialog({
      open: true,
      link: null,
      defaultCategoryId: defaultCatId || flatCategoryOptions[0]?.id,
    })
  }

  const openEditLinkModal = (link: LinkDTO) => {
    setLinkDialog({ open: true, link })
  }

  const handleDeleteLink = async (link: LinkDTO) => {
    const ok = await confirm({
      title: '确认删除链接',
      description: `是否确定删除“${link.title}”？此操作不可撤销。`,
      confirmText: '删除',
    })
    if (!ok) return
    try {
      await api.deleteLink(link.id)
      await invalidate()
      notifySuccess('链接已删除')
    } catch (err) {
      notifyError(err, '删除链接失败')
    }
  }

  const openCreateCategoryModal = (defaultParentId?: number | null) => {
    setCategoryDialog({ open: true, defaultParentId: defaultParentId ?? undefined })
  }

  const openEditCategoryModal = (cat: {
    id: number
    name: string
    parentId?: number | null
    icon?: string | null
    description?: string | null
    sort?: number
    isPrivate?: boolean
  }) => {
    setCategoryDialog({
      open: true,
      category: {
        id: cat.id,
        name: cat.name,
        parentId: cat.parentId ?? undefined,
        icon: cat.icon ?? null,
        description: cat.description ?? null,
        sort: cat.sort ?? 10,
        isPrivate: !!cat.isPrivate,
      },
      // 主分类下已有子分类时禁止改为二级，与服务端约束一致。
      hasChildren: (data?.groups.find((g) => g.id === cat.id)?.categories.length ?? 0) > 0,
    })
  }

  const handleDeleteCategory = async () => {
    if (!deletingCategory) return
    setIsDeletingCat(true)
    try {
      await api.deleteCategory(
        deletingCategory.id,
        deleteCategoryMode,
        deleteCategoryMode === 'move' ? moveTargetCatId : undefined,
      )
      await invalidate()
      setDeletingCategory(null)
      setCategoryDialog((prev) => ({ ...prev, open: false }))
      notifySuccess('分类已删除')
    } catch (err) {
      notifyError(err, '删除分类失败')
    } finally {
      setIsDeletingCat(false)
    }
  }

  const handleDownloadQR = () => {
    if (!qrCanvasRef.current) return
    const a = document.createElement('a')
    a.href = qrCanvasRef.current.toDataURL('image/png')
    a.download = `${qrModal.title || 'qrcode'}.png`
    a.click()
  }

  const handleCopyQRLink = () => void qrCopy.copy(qrModal.url)

  if (siteSettings?.site.requireLogin && me && me.auth !== 'admin') {
    const redirect = encodeURIComponent(window.location.pathname + window.location.search)
    return <Navigate to={`/login?redirect=${redirect}`} replace />
  }

  if (isLoading) {
    return (
      <div className='flex min-h-screen items-center justify-center bg-[#f4f5f7] dark:bg-[#0f1114]'>
        <div className='flex flex-col items-center gap-3 text-zinc-400'>
          <RefreshCw className='size-8 animate-spin text-zinc-600 dark:text-zinc-300' />
          <p className='text-sm font-medium'>正在加载导航数据...</p>
        </div>
      </div>
    )
  }

  if (error) {
    if (error instanceof ApiError && error.status === 401) {
      const redirect = encodeURIComponent(window.location.pathname + window.location.search)
      return <Navigate to={`/login?redirect=${redirect}`} replace />
    }
    return (
      <div className='flex min-h-screen items-center justify-center bg-[#f4f5f7] dark:bg-[#0f1114] p-4'>
        <div className='max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900'>
          <div className='flex items-center gap-3 text-red-500'>
            <AlertTriangle className='size-6' />
            <h2 className='text-base font-semibold text-zinc-900 dark:text-zinc-100'>加载失败</h2>
          </div>
          <p className='mt-2 text-sm text-zinc-500 dark:text-zinc-400'>{error.message}</p>
          <button
            type='button'
            onClick={() => void refetch()}
            disabled={isFetching}
            className='mt-4 rounded-lg bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
          >
            {isFetching ? '正在重试...' : '重新加载'}
          </button>
        </div>
      </div>
    )
  }

  if (!data) return null

  const isInitialEmpty = displayGroups.every(
    (g) => g.links.length === 0 && g.categories.every((c) => c.links.length === 0),
  )
  const showCategoryIcons = !data.site.hideCategoryIcons
  const cardGrid = CARD_GRID[appearance?.cardDensity ?? 'comfortable'] ?? CARD_GRID.comfortable
  const sidebarWidth = SIDEBAR_WIDTH[appearance?.sidebarWidth ?? data.site.sidebarWidth] ?? SIDEBAR_WIDTH.normal
  const searchEnabled = appearance?.searchEnabled ?? data.site.searchEnabled

  const linkGrid = `${cardGrid.mobile} ${cardGrid.sm} ${cardGrid.wide} ${cardGrid.gap}`
  const tileGrid = `${mobileTileGridClass(mobileDisplay.tileColumns)} gap-x-1 gap-y-2`
  // 移动端搜索栏受全站开关与移动端开关共同控制。
  const mobileSearchVisible = searchEnabled && mobileDisplay.searchEnabled
  // 品牌下方与顶部无品牌均让顶栏退场，搜索栏落到内容区。
  const detachedSearch = tileMode && mobileSearchVisible && mobileDisplay.searchPosition !== 'top'
  const heroSearch = detachedSearch && mobileDisplay.searchPosition === 'hero'

  return (
    <div
      className='min-h-screen bg-[#f4f5f7] dark:bg-[#0f1114] text-zinc-800 dark:text-zinc-100 transition-colors duration-200 font-sans'
      style={{
        background: (theme === 'dark' ? data.site.backgroundDark : data.site.backgroundLight) || undefined,
      }}
    >
      {sidebarOpen && (
        <div
          className='fixed inset-0 z-40 bg-black/40 backdrop-blur-xs md:hidden'
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {!tileMode && (
      <aside
        className={`fixed top-0 bottom-0 left-0 z-50 flex ${sidebarWidth.aside} flex-col border-r border-zinc-200/80 bg-[#fafafa] transition-transform duration-300 ease-in-out dark:border-zinc-800/80 dark:bg-[#15171a] md:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className='flex h-16 items-center justify-center border-b border-zinc-200/60 px-4 dark:border-zinc-800/60'>
          <SiteBrand
            name={data.site.logoText || 'NextNav'}
            logoUrl={data.site.logoUrl}
            logoMode={data.site.logoMode}
            className='-translate-x-1.5 max-w-full'
          >
            <button
              type='button'
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className={`min-w-0 truncate text-left font-bold text-zinc-900 transition hover:text-zinc-600 dark:text-zinc-100 dark:hover:text-zinc-300 ${
                data.site.logoMode === 'text_only' ? 'text-2xl' : 'text-xl'
              }`}
            >
              {data.site.logoText || 'NextNav'}
            </button>
          </SiteBrand>
        </div>

        <nav className='flex-1 overflow-y-auto px-3 py-4 space-y-1 select-none no-scrollbar hover:scrollbar-thin'>
          {displayGroups.map((group) => {
            const hasSub = group.categories && group.categories.length > 0
            const isGroupOpen = !!openGroupIds[group.id]
            const isGroupActive = activeId === `group-${group.id}`

            return (
              <div key={group.id} className='space-y-0.5'>
                {isAdmin ? (
                  <CategoryContextMenu
                    className={`group flex items-center justify-between rounded-xl px-3 py-2 text-sm font-medium transition cursor-pointer ${
                      isGroupActive
                        ? 'bg-zinc-200/80 text-zinc-950 dark:bg-zinc-800/80 dark:text-zinc-100 font-semibold shadow-2xs'
                        : 'text-zinc-600 hover:bg-zinc-200/40 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100'
                    }`}
                    onClick={() => scrollToCategory(`group-${group.id}`)}
                    onEdit={() => openEditCategoryModal(group)}
                    onDelete={() => setDeletingCategory({ id: group.id, name: group.name })}
                  >
                    <div className='flex items-center gap-2.5 truncate'>
                      {showCategoryIcons && (
                        <CategoryIcon
                          icon={group.icon || group.iconUrl}
                          isRoot={true}
                          className={`size-4 shrink-0 ${isGroupActive ? 'text-zinc-900 dark:text-zinc-100' : 'text-zinc-400 group-hover:text-zinc-700 dark:text-zinc-500 dark:group-hover:text-zinc-300'}`}
                        />
                      )}
                      <span className='truncate'>{group.name}</span>
                    </div>

                    {hasSub && (
                      <button
                        type='button'
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleGroup(group.id)
                        }}
                        className='rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200 transition'
                      >
                        {isGroupOpen ? (
                          <ChevronDown className='size-3.5' />
                        ) : (
                          <ChevronRight className='size-3.5' />
                        )}
                      </button>
                    )}
                  </CategoryContextMenu>
                ) : (
                  <div
                    className={`group flex items-center justify-between rounded-xl px-3 py-2 text-sm font-medium transition cursor-pointer ${
                      isGroupActive
                        ? 'bg-zinc-200/80 text-zinc-950 dark:bg-zinc-800/80 dark:text-zinc-100 font-semibold shadow-2xs'
                        : 'text-zinc-600 hover:bg-zinc-200/40 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100'
                    }`}
                    onClick={() => scrollToCategory(`group-${group.id}`)}
                  >
                    <div className='flex items-center gap-2.5 truncate'>
                      {showCategoryIcons && (
                        <CategoryIcon
                          icon={group.icon || group.iconUrl}
                          isRoot={true}
                          className={`size-4 shrink-0 ${isGroupActive ? 'text-zinc-900 dark:text-zinc-100' : 'text-zinc-400 group-hover:text-zinc-700 dark:text-zinc-500 dark:group-hover:text-zinc-300'}`}
                        />
                      )}
                      <span className='truncate'>{group.name}</span>
                    </div>

                    {hasSub && (
                      <button
                        type='button'
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleGroup(group.id)
                        }}
                        className='rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200 transition'
                      >
                        {isGroupOpen ? (
                          <ChevronDown className='size-3.5' />
                        ) : (
                          <ChevronRight className='size-3.5' />
                        )}
                      </button>
                    )}
                  </div>
                )}

                {hasSub && isGroupOpen && (
                  <div className='pl-6 space-y-0.5 pt-0.5'>
                    {group.categories.map((sub) => {
                      const isSubActive = activeId === `cat-${sub.id}`
                      return isAdmin ? (
                        <CategoryContextMenu
                          key={sub.id}
                          onClick={() => scrollToCategory(`cat-${sub.id}`)}
                          className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition cursor-pointer ${
                            isSubActive
                              ? 'bg-zinc-200/70 text-zinc-950 dark:bg-zinc-800/60 dark:text-zinc-100 font-medium'
                              : 'text-zinc-500 hover:bg-zinc-200/40 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/40 dark:hover:text-zinc-200'
                          }`}
                          onEdit={() => openEditCategoryModal({ ...sub, parentId: group.id })}
                          onDelete={() => setDeletingCategory({ id: sub.id, name: sub.name })}
                        >
                          {showCategoryIcons && (
                            <CategoryIcon
                              icon={sub.icon || sub.iconUrl}
                              isRoot={false}
                              className='size-3 shrink-0 text-zinc-400 dark:text-zinc-500'
                            />
                          )}
                          <span className='truncate'>{sub.name}</span>
                        </CategoryContextMenu>
                      ) : (
                        <div
                          key={sub.id}
                          onClick={() => scrollToCategory(`cat-${sub.id}`)}
                          className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition cursor-pointer ${
                            isSubActive
                              ? 'bg-zinc-200/70 text-zinc-950 dark:bg-zinc-800/60 dark:text-zinc-100 font-medium'
                              : 'text-zinc-500 hover:bg-zinc-200/40 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/40 dark:hover:text-zinc-200'
                          }`}
                        >
                          {showCategoryIcons && (
                            <CategoryIcon
                              icon={sub.icon || sub.iconUrl}
                              isRoot={false}
                              className='size-3 shrink-0 text-zinc-400 dark:text-zinc-500'
                            />
                          )}
                          <span className='truncate'>{sub.name}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </nav>
      </aside>
      )}

      <main className={`min-h-screen flex flex-col ${sidebarWidth.main} transition-all`}>
        {!detachedSearch && (
          <div className='sticky top-0 z-30 flex h-14 items-center justify-between border-b border-zinc-200/80 bg-white/90 px-4 backdrop-blur-md dark:border-zinc-800/80 dark:bg-[#15171a]/90 md:hidden'>
            {tileMode ? (
              <div className='size-9' />
            ) : (
              <button
                type='button'
                onClick={() => setSidebarOpen(true)}
                className='rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
                aria-label='打开分类侧边栏'
              >
                <Menu className='size-5' />
              </button>
            )}
            <span
              className={`min-w-0 truncate font-bold text-zinc-900 dark:text-zinc-100 ${
                data.site.logoMode === 'text_only' ? 'text-lg' : ''
              }`}
            >
              {data.site.logoText || 'NextNav'}
            </span>
            <div className='w-8 shrink-0' />
          </div>
        )}

        <div
          className={`w-full ${CONTENT_WIDTH[appearance?.contentWidth ?? data.site.contentWidth] ?? CONTENT_WIDTH.normal} mx-auto px-6 sm:px-10 lg:px-12 space-y-10 ${
            detachedSearch ? 'pt-12 pb-8' : 'py-8'
          }`}
        >
          {heroSearch && (
            <div className='flex justify-center'>
              <SiteBrand
                name={data.site.logoText || 'NextNav'}
                logoUrl={data.site.logoUrl}
                logoMode={data.site.logoMode}
                logoClassName={data.site.logoMode === 'image' ? 'h-14 w-auto' : 'size-14'}
                className='gap-3'
              >
                <span className='text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100'>
                  {data.site.logoText || 'NextNav'}
                </span>
              </SiteBrand>
            </div>
          )}

          {data.site.customHeader && (
            <div dangerouslySetInnerHTML={{ __html: data.site.customHeader }} />
          )}

          <div className='max-w-3xl mx-auto w-full space-y-4'>
            {data.site.announcement && (!isMobile || mobileDisplay.announcementEnabled) && (
              <AnnouncementBar text={data.site.announcement} />
            )}
            {mobileSearchVisible && (
            <form onSubmit={handleSearchSubmit} className='relative w-full'>
              <div className='relative flex items-center rounded-full border border-black/[0.06] bg-white shadow-xs transition-all focus-within:border-black/20 focus-within:shadow-md dark:border-white/[0.08] dark:bg-[#181a1f] dark:focus-within:border-white/20'>
                <div ref={engineDropdownRef} className='relative shrink-0'>
                  <button
                    type='button'
                    onClick={() => setShowEngineDropdown(!showEngineDropdown)}
                    className='flex items-center gap-1 pl-4 pr-3 py-3 text-xs font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white transition'
                  >
                    <span>{(searchEngines[engineIndex] ?? searchEngines[0]).name}</span>
                    <ChevronDown className='size-3 text-zinc-400' />
                  </button>

                  {showEngineDropdown && (
                    <div className='absolute left-2 top-full mt-1.5 z-40 w-28 rounded-xl border border-black/[0.06] bg-white p-1 shadow-lg dark:border-white/[0.08] dark:bg-[#1c1f26] text-xs'>
                      {searchEngines.map((eng, idx) => (
                        <button
                          key={eng.id}
                          type='button'
                          onClick={() => {
                            setEngineIndex(idx)
                            setShowEngineDropdown(false)
                            searchInputRef.current?.focus()
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${
                            engineIndex === idx
                              ? 'bg-zinc-100 text-zinc-950 font-semibold dark:bg-zinc-800 dark:text-zinc-100'
                              : 'text-zinc-700 hover:bg-zinc-50 dark:text-zinc-200 dark:hover:bg-zinc-800/60'
                          }`}
                        >
                          <span>{eng.name}</span>
                          {engineIndex === idx && <Check className='size-3' />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className='h-4 w-px bg-black/[0.08] dark:bg-white/[0.1]' />

                <input
                  ref={searchInputRef}
                  type='search'
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder='请输入关键词检索或外部搜索...'
                  className='w-full bg-transparent px-3 py-3 text-sm text-zinc-900 placeholder-zinc-400 outline-hidden dark:text-zinc-100 dark:placeholder-zinc-500'
                />

                {keyword && (
                  <button
                    type='button'
                    onClick={() => {
                      setKeyword('')
                      searchInputRef.current?.focus()
                    }}
                    className='p-1 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200'
                    title='清空输入'
                  >
                    <X className='size-4' />
                  </button>
                )}

                <button
                  type='submit'
                  className='mr-1.5 flex size-9 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white transition'
                  title='搜索'
                >
                  <Search className='size-4' />
                </button>
              </div>
            </form>
            )}

            {mobileSearchVisible && debouncedKeyword.trim() && (
              <div className='mt-2.5 flex items-center justify-between px-2 text-xs text-zinc-500 dark:text-zinc-400'>
                <span>站内匹配到 {totalMatched} 个链接</span>
                <button
                  type='button'
                  onClick={() => setKeyword('')}
                  className='text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
                >
                  清除检索
                </button>
              </div>
            )}
          </div>

          <div className='space-y-6'>
          {isInitialEmpty ? (
            <div className='rounded-2xl border border-dashed border-zinc-300 p-12 text-center dark:border-zinc-800'>
              <p className='text-sm text-zinc-500 dark:text-zinc-400'>暂无导航链接数据。</p>
              {isAdmin && (
                <div className='mt-3 flex justify-center gap-2'>
                  <button
                    type='button'
                    onClick={() => openCreateCategoryModal(null)}
                    className='rounded-xl border border-zinc-300 bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                  >
                    + 新建分类
                  </button>
                  <button
                    type='button'
                    onClick={() => openCreateLinkModal()}
                    className='rounded-xl bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                  >
                    + 添加链接
                  </button>
                </div>
              )}
            </div>
          ) : debouncedKeyword.trim() && totalMatched === 0 ? (
            <div className='rounded-2xl border border-dashed border-zinc-300 p-12 text-center dark:border-zinc-800'>
              <p className='text-sm text-zinc-500 dark:text-zinc-400'>
                未找到与 “{debouncedKeyword}” 相关的站内链接。
              </p>
              <button
                type='button'
                onClick={() => {
                  setKeyword('')
                  searchInputRef.current?.focus()
                }}
                className='mt-3 text-xs text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
              >
                清空关键词
              </button>
            </div>
          ) : tileMode ? (
            <div className={`grid ${tileGrid}`}>
              {tileLinks.map((link) => (
                <LinkCard
                  key={link.id}
                  link={link}
                  {...linkReorder.getCardProps(link)}
                  newTab={data.site.openInNewTab}
                  isAdmin={isAdmin}
                  variant='tile'
                  tileColumns={mobileDisplay.tileColumns}
                  onShowQR={(url, title) => setQrModal({ open: true, url, title })}
                  onEdit={(l) => openEditLinkModal(l)}
                  onDelete={(l) => void handleDeleteLink(l)}
                />
              ))}
            </div>
          ) : (
            filteredGroups.map((group) => {
              const hasGroupContent =
                group.links.length > 0 ||
                group.categories.some((c) => c.links.length > 0)

              if (!hasGroupContent) return null

              const allGroupLinks = [
                ...group.links,
                ...group.categories.flatMap((c) => c.links),
              ]
              const groupActiveSub = tabsLayout ? activeSubOf(group) : undefined

              return (
                <div
                  key={group.id}
                  id={`group-${group.id}`}
                  className='group/root scroll-mt-6 space-y-5'
                >
                  <div className='flex items-center justify-between pt-2'>
                    <div className='flex items-baseline gap-2.5'>
                      <div className='flex items-center gap-2'>
                        {showCategoryIcons && (
                          <CategoryIcon
                            icon={group.icon || group.iconUrl}
                            isRoot={true}
                            className='size-4 text-zinc-800 dark:text-zinc-200'
                          />
                        )}
                        <h2 className='text-lg font-bold text-zinc-900 dark:text-zinc-100'>
                          {group.name}
                        </h2>
                      </div>
                      {group.description && (
                        <span className='text-xs text-zinc-400 dark:text-zinc-500 font-normal'>
                          {group.description}
                        </span>
                      )}
                    </div>

                    <div className='flex items-center gap-1.5'>
                      {isAdmin && (
                        <button
                          type='button'
                          onClick={() => openCreateLinkModal(group.id)}
                          className='opacity-0 group-hover/root:opacity-100 focus-visible:opacity-100 flex size-7 items-center justify-center rounded-lg border border-black/[0.06] bg-white text-zinc-400 shadow-2xs hover:border-black/20 hover:text-zinc-900 dark:border-white/[0.08] dark:bg-zinc-800/80 dark:text-zinc-400 dark:hover:text-white dark:hover:border-white/20 transition'
                          title='添加链接'
                          aria-label='添加链接'
                        >
                          <Plus className='size-3.5' />
                        </button>
                      )}
                      {allGroupLinks.length > 0 && (
                        <button
                          type='button'
                          onClick={() => handleOpenAll(group.name, allGroupLinks)}
                          className='opacity-0 group-hover/root:opacity-100 focus-visible:opacity-100 flex size-7 items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition'
                          title={`一键打开此分类下全部 ${allGroupLinks.length} 个链接`}
                          aria-label={`一键打开此分类下全部 ${allGroupLinks.length} 个链接`}
                        >
                          <ExternalLink className='size-3.5' />
                        </button>
                      )}
                    </div>
                  </div>

                  {group.links.length > 0 && (
                    <div className={`grid ${linkGrid}`}>
                      {group.links.map((link) => (
                        <LinkCard
                          key={link.id}
                          link={link}
                          {...linkReorder.getCardProps(link)}
                          newTab={data.site.openInNewTab}
                          isAdmin={isAdmin}
                          variant='card'
                          onShowQR={(url, title) => setQrModal({ open: true, url, title })}
                          onEdit={(l) => openEditLinkModal(l)}
                          onDelete={(l) => void handleDeleteLink(l)}
                        />
                      ))}
                    </div>
                  )}

                  {tabsLayout && group.categories.length > 0 && (
                    <div className='flex flex-wrap items-center gap-1.5'>
                      {group.categories.map((sub) => {
                        const selected = sub.id === groupActiveSub?.id
                        return (
                          <button
                            key={sub.id}
                            type='button'
                            aria-pressed={selected}
                            onClick={() => {
                              setActiveSubIds((prev) => ({ ...prev, [group.id]: sub.id }))
                              setActiveId(`cat-${sub.id}`)
                            }}
                            className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                              selected
                                ? 'bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900'
                                : 'text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100'
                            }`}
                          >
                            {sub.name}
                          </button>
                        )
                      })}

                      {groupActiveSub?.description && (
                        <span className='text-xs font-normal text-zinc-400 dark:text-zinc-500'>
                          {groupActiveSub.description}
                        </span>
                      )}

                      {isAdmin && groupActiveSub && (
                        <button
                          type='button'
                          onClick={() => openCreateLinkModal(groupActiveSub.id)}
                          className='ml-1 opacity-0 group-hover/root:opacity-100 focus-visible:opacity-100 flex size-6 items-center justify-center rounded-md border border-black/[0.06] bg-white text-zinc-400 hover:border-black/20 hover:text-zinc-900 dark:border-white/[0.08] dark:bg-zinc-800/80 dark:hover:text-white dark:hover:border-white/20 transition'
                          title='添加链接'
                          aria-label='添加链接'
                        >
                          <Plus className='size-3' />
                        </button>
                      )}
                    </div>
                  )}

                  {group.categories.map((sub) => {
                    // 标签页模式仅渲染选中的二级分类，堆叠模式跳过空分类。
                    if (tabsLayout ? sub.id !== groupActiveSub?.id : sub.links.length === 0) return null
                    return (
                      <div
                        key={sub.id}
                        {...(tabsLayout ? {} : { id: `cat-${sub.id}` })}
                        className={`group/sub scroll-mt-6 space-y-3 ${tabsLayout ? '' : 'pt-2'}`}
                      >
                        {!tabsLayout && (
                          <div className='flex items-center justify-between'>
                            <div className='flex items-center gap-2'>
                              {showCategoryIcons && (
                                <CategoryIcon
                                  icon={sub.icon || sub.iconUrl}
                                  isRoot={false}
                                  className='size-3.5 text-zinc-400 dark:text-zinc-500'
                                />
                              )}
                              <h3 className='text-sm font-semibold text-zinc-800 dark:text-zinc-200'>
                                {sub.name}
                              </h3>
                              {sub.description && (
                                <span className='text-xs text-zinc-400 dark:text-zinc-500 font-normal'>
                                  - {sub.description}
                                </span>
                              )}
                            </div>

                            <div className='flex items-center gap-1.5'>
                              {isAdmin && (
                                <button
                                  type='button'
                                  onClick={() => openCreateLinkModal(sub.id)}
                                  className='opacity-0 group-hover/sub:opacity-100 focus-visible:opacity-100 flex size-6 items-center justify-center rounded-md border border-black/[0.06] bg-white text-zinc-400 hover:border-black/20 hover:text-zinc-900 dark:border-white/[0.08] dark:bg-zinc-800/80 dark:hover:text-white dark:hover:border-white/20 transition'
                                  title='添加链接'
                                  aria-label='添加链接'
                                >
                                  <Plus className='size-3' />
                                </button>
                              )}
                              {sub.links.length > 0 && (
                                <button
                                  type='button'
                                  onClick={() => handleOpenAll(sub.name, sub.links)}
                                  className='opacity-0 group-hover/sub:opacity-100 focus-visible:opacity-100 flex size-6 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition'
                                  title={`一键打开子分类下全部 ${sub.links.length} 个链接`}
                                  aria-label={`一键打开子分类下全部 ${sub.links.length} 个链接`}
                                >
                                  <ExternalLink className='size-3' />
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {sub.links.length > 0 ? (
                          <div className={`grid ${linkGrid}`}>
                            {sub.links.map((link) => (
                              <LinkCard
                                key={link.id}
                                link={link}
                                {...linkReorder.getCardProps(link)}
                                newTab={data.site.openInNewTab}
                                isAdmin={isAdmin}
                                variant='card'
                                onShowQR={(url, title) => setQrModal({ open: true, url, title })}
                                onEdit={(l) => openEditLinkModal(l)}
                                onDelete={(l) => void handleDeleteLink(l)}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className='rounded-xl border border-dashed border-zinc-200 p-4 text-center text-xs text-zinc-400 dark:border-zinc-800'>
                            暂无链接
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })
          )}
          </div>

          {data.site.footerText && (
            <footer className='border-t border-zinc-200/70 pt-6 text-center text-xs text-zinc-400 dark:border-zinc-800/70 dark:text-zinc-500'>
              {data.site.footerText}
            </footer>
          )}

          {data.site.customFooter && (
            <div dangerouslySetInnerHTML={{ __html: data.site.customFooter }} />
          )}
        </div>
      </main>

      <div className='fixed right-6 bottom-6 z-40 flex flex-col items-center gap-2 select-none'>
        <div className='flex flex-col items-center gap-1.5 rounded-2xl border border-black/[0.06] bg-white/95 p-1.5 shadow-xl backdrop-blur-md dark:border-white/[0.08] dark:bg-[#181a1f]/95'>
          {isAdmin && (
            <button
              type='button'
              onClick={() => setAddOpen(true)}
              className='flex size-9 items-center justify-center rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white transition'
              title='新建链接或分类'
              aria-label='新建链接或分类'
            >
              <Plus className='size-4' />
            </button>
          )}

          <AppearanceMenu
            theme={theme}
            cardDensity={appearance?.cardDensity ?? 'comfortable'}
            mobileLayout={activeMobileLayout}
            showMobileLayout={isMobile}
            tileMode={tileMode}
            sidebarWidth={appearance?.sidebarWidth ?? 'normal'}
            contentWidth={appearance?.contentWidth ?? 'normal'}
            subCategoryLayout={appearance?.subCategoryLayout ?? 'stack'}
            categoryInitialState={categoryInitialState}
            categoryAccordion={categoryAccordion}
            searchEnabled={searchEnabled}
            onThemeChange={handleThemeChange}
            onCardDensityChange={handleCardDensityChange}
            onMobileLayoutChange={handleMobileLayoutChange}
            onSidebarWidthChange={handleSidebarWidthChange}
            onContentWidthChange={handleContentWidthChange}
            onSubCategoryLayoutChange={handleSubCategoryLayoutChange}
            onCategoryInitialStateChange={handleCategoryInitialStateChange}
            onCategoryAccordionChange={handleCategoryAccordionChange}
            onSearchEnabledChange={handleSearchEnabledChange}
            onReset={handleResetAppearance}
          />

          <button
            type='button'
            onClick={handleRefresh}
            disabled={refreshing}
            className='flex size-9 items-center justify-center rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white transition disabled:opacity-50'
            title='刷新导航数据'
            aria-label='刷新导航数据'
          >
            <RefreshCw className={`size-4 ${refreshing ? 'animate-spin text-zinc-900 dark:text-zinc-100' : ''}`} />
          </button>

          {isAdmin ? (
            <Link
              to='/admin'
              className='flex size-9 items-center justify-center rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white transition'
              title='进入管理后台'
            >
              <Settings className='size-4' />
            </Link>
          ) : (
            !data.site.hideLoginIcon && (
              <button
                type='button'
                onClick={() => setLoginOpen(true)}
                className='flex size-9 items-center justify-center rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white transition'
                title='登录'
                aria-label='登录'
              >
                <User className='size-4' />
              </button>
            )
          )}

          {isAdmin && (
            <button
              type='button'
              onClick={() => void signOut()}
              className='flex size-9 items-center justify-center rounded-xl text-zinc-600 hover:bg-red-50 hover:text-red-600 dark:text-zinc-300 dark:hover:bg-red-950/30 dark:hover:text-red-400 transition'
              title='退出登录'
            >
              <LogOut className='size-4' />
            </button>
          )}
        </div>

        {showScrollTop && (
          <button
            type='button'
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className='flex size-9 items-center justify-center rounded-full border border-zinc-200/80 bg-white/95 text-zinc-600 shadow-md backdrop-blur-md hover:bg-zinc-900 hover:text-white dark:border-zinc-800 dark:bg-[#1a1d24]/95 dark:text-zinc-300 dark:hover:bg-zinc-100 dark:hover:text-zinc-900 transition'
            title='回到顶部'
          >
            <ArrowUp className='size-4' />
          </button>
        )}
      </div>

      {!data.site.hideLoginIcon && (
        <LoginDialog open={loginOpen} onClose={() => setLoginOpen(false)} />
      )}

      <AddDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        categories={categoryTree}
        rootGroups={rootGroups}
        faviconServiceUrl={data.site.faviconServiceUrl}
        onSuccess={invalidate}
      />

      <LinkDialog
        open={linkDialog.open}
        onOpenChange={(open) => setLinkDialog((prev) => ({ ...prev, open }))}
        link={linkDialog.link}
        defaultCategoryId={linkDialog.defaultCategoryId}
        categories={categoryTree}
        faviconServiceUrl={data.site.faviconServiceUrl}
        onSuccess={invalidate}
      />

      <CategoryDialog
        open={categoryDialog.open}
        onOpenChange={(open) => setCategoryDialog((prev) => ({ ...prev, open }))}
        category={categoryDialog.category}
        defaultParentId={categoryDialog.defaultParentId}
        rootGroups={rootGroups}
        hasChildren={categoryDialog.hasChildren}
        onSuccess={invalidate}
        onDelete={
          categoryDialog.category && categoryDialog.category.id !== undefined
            ? () => {
                const category = categoryDialog.category!
                setCategoryDialog((prev) => ({ ...prev, open: false }))
                setDeletingCategory({ id: category.id!, name: category.name })
              }
            : undefined
        }
      />

      {deletingCategory && (
        <div className='fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs'>
          <div className='w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-800 dark:bg-[#1a1d24] animate-in fade-in zoom-in-95 duration-150'>
            <h3 className='text-base font-semibold text-zinc-900 dark:text-zinc-100'>
              确认删除分类 “{deletingCategory.name}”？
            </h3>
            <div className='mt-3 space-y-2 text-xs text-zinc-600 dark:text-zinc-300'>
              <label className='flex items-center gap-2 cursor-pointer'>
                <input
                  type='radio'
                  name='deleteCategoryMode'
                  checked={deleteCategoryMode === 'delete'}
                  onChange={() => setDeleteCategoryMode('delete')}
                />
                <span>直接删除分类及其所有链接</span>
              </label>

              <label className='flex items-center gap-2 cursor-pointer'>
                <input
                  type='radio'
                  name='deleteCategoryMode'
                  checked={deleteCategoryMode === 'move'}
                  onChange={() => setDeleteCategoryMode('move')}
                />
                <span>保留链接，转移至其他分类:</span>
              </label>

              {deleteCategoryMode === 'move' && (
                <select
                  value={moveTargetCatId ?? ''}
                  onChange={(e) => setMoveTargetCatId(e.target.value ? Number(e.target.value) : undefined)}
                  className='mt-1 w-full rounded-lg border border-zinc-200 p-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-800'
                >
                  <option value=''>请选择目标分类</option>
                  {flatCategoryOptions
                    .filter((c) => c.id !== deletingCategory.id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              )}
            </div>

            <div className='mt-5 flex justify-end gap-2'>
              <button
                type='button'
                onClick={() => setDeletingCategory(null)}
                disabled={isDeletingCat}
                className='rounded-xl border border-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'
              >
                取消
              </button>
              <button
                type='button'
                onClick={handleDeleteCategory}
                disabled={isDeletingCat || (deleteCategoryMode === 'move' && !moveTargetCatId)}
                className='rounded-xl bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50'
              >
                {isDeletingCat ? '正在删除...' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}

      <Dialog open={qrModal.open} onOpenChange={(open) => setQrModal((prev) => ({ ...prev, open }))}>
        <DialogContent className='text-center sm:max-w-xs'>
          <DialogHeader className='min-w-0'>
            <DialogTitle className='truncate text-sm'>{qrModal.title || '链接二维码'}</DialogTitle>
            <DialogDescription className='sr-only'>扫码或复制链接以分享</DialogDescription>
          </DialogHeader>

          <div className='flex w-full min-w-0 flex-col items-center justify-center'>
            <div className='max-w-full rounded-xl border border-zinc-100 bg-white p-2.5 shadow-inner'>
              <canvas
                ref={attachQrCanvas}
                width={200}
                height={200}
                className='block h-auto max-w-full'
              />
            </div>
            <p className='mt-3 w-full min-w-0 truncate px-2 text-xs text-muted-foreground' title={qrModal.url}>
              {qrModal.url}
            </p>
          </div>

          <DialogFooter className='grid grid-cols-2 gap-2 sm:grid-cols-2'>
            <Button
              type='button'
              variant='outline'
              onClick={handleCopyQRLink}
              className='gap-1.5'
            >
              {qrCopy.state === 'copied' ? (
                <Check className='size-3.5 text-green-500' />
              ) : qrCopy.state === 'failed' ? (
                <AlertTriangle className='size-3.5 text-red-500' />
              ) : (
                <Copy className='size-3.5' />
              )}
              <span>
                {qrCopy.state === 'copied' ? '已复制' : qrCopy.state === 'failed' ? '复制失败' : '复制链接'}
              </span>
            </Button>
            <Button type='button' onClick={handleDownloadQR} className='gap-1.5'>
              <Download className='size-3.5' />
              下载 PNG
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
