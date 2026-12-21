import { FolderInput, Home, PlusCircle, Settings, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { browser } from 'wxt/browser'
import { SettingsPanel } from '../../components/SettingsPanel'
import { cn } from '../../lib/cn'
import { errorText } from '../../lib/api'
import { createAuthorizedApi } from '../../lib/client'
import { isConfigured, type ExtensionSettings } from '../../lib/settings'
import { readActiveTab, readHomeCache, readSettings, writeActiveTab, writeHomeCache } from '../../lib/storage'
import type { GroupDTO, HomeResponse } from '../../lib/types'
import { AddTab } from './tabs/AddTab'
import { HomeTab } from './tabs/HomeTab'
import { ImportTab } from './tabs/ImportTab'

type TabKey = 'home' | 'add' | 'import' | 'settings'
type Status = 'loading' | 'unconfigured' | 'ready' | 'error'

const TABS: Array<{ key: TabKey; label: string; icon: LucideIcon }> = [
  { key: 'home', label: '首页', icon: Home },
  { key: 'add', label: '添加链接', icon: PlusCircle },
  { key: 'import', label: '导入书签', icon: FolderInput },
  { key: 'settings', label: '设置', icon: Settings },
]

export function App() {
  const [tab, setTab] = useState<TabKey>('home')
  const [status, setStatus] = useState<Status>('loading')
  const [settings, setSettings] = useState<ExtensionSettings | null>(null)
  const [groups, setGroups] = useState<GroupDTO[]>([])
  const [loadError, setLoadError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [page, setPage] = useState({ url: '', title: '' })
  // 已访问的标签保持挂载，切换时不丢失输入与滚动位置。
  const [visited, setVisited] = useState<TabKey[]>(['home'])
  const [tabReady, setTabReady] = useState(false)
  const mainRef = useRef<HTMLElement | null>(null)

  function selectTab(next: TabKey) {
    setTab(next)
    setVisited(previous => (previous.includes(next) ? previous : [...previous, next]))
  }

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [tab])

  // 记住停留的标签，下次点开扩展回到同一面板。
  useEffect(() => {
    if (!tabReady) return
    void writeActiveTab(tab)
  }, [tab, tabReady])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [stored, tabs, savedTab] = await Promise.all([
        readSettings(),
        browser.tabs.query({ active: true, currentWindow: true }),
        readActiveTab(),
      ])
      if (cancelled) return

      setSettings(stored)
      setPage({ url: tabs[0]?.url ?? '', title: tabs[0]?.title ?? '' })

      const restored = TABS.find(item => item.key === savedTab)?.key
      if (restored) {
        setTab(restored)
        setVisited(previous => (previous.includes(restored) ? previous : [...previous, restored]))
      }
      setTabReady(true)

      if (!isConfigured(stored)) {
        setStatus('unconfigured')
        return
      }

      const cache = await readHomeCache(stored.baseUrl)
      if (cancelled) return
      // 先用当前站点的缓存渲染，再静默刷新，避免每次打开都等网络。
      if (cache) {
        setGroups(cache.groups)
        setStatus('ready')
      }
      await loadHome(stored, { hasCache: Boolean(cache) })
    })()
    return () => {
      cancelled = true
    }
    // 弹窗只在打开时初始化一次。
  }, [])

  async function loadHome(current: ExtensionSettings, options: { hasCache?: boolean } = {}) {
    try {
      const api = await createAuthorizedApi(current)
      const home: HomeResponse = await api.home()
      setGroups(home.groups)
      setStatus('ready')
      setLoadError('')
      try {
        await writeHomeCache(current.baseUrl, home.groups)
      } catch {
        // 缓存写入失败不影响本次展示。
      }
    } catch (error) {
      setLoadError(errorText(error))
      setStatus(options.hasCache ? 'ready' : 'error')
    }
  }

  async function refresh() {
    if (!settings) return
    setRefreshing(true)
    await loadHome(settings, { hasCache: groups.length > 0 })
    setRefreshing(false)
  }

  async function handleSettingsSaved(next: ExtensionSettings) {
    setSettings(next)
    // 站点已更换，先清空旧站数据，避免请求失败时添加页仍显示旧分类。
    setGroups([])
    setStatus('loading')
    await loadHome(next)
    selectTab('home')
  }

  async function openLink(url: string) {
    await browser.tabs.create({ url })
    window.close()
  }

  // 读取标签偏好期间留白，避免先闪首页再跳到目标面板。
  if (!tabReady) {
    return <div className='h-[580px] w-[400px] bg-background' />
  }

  const title = TABS.find(item => item.key === tab)?.label ?? 'NextNav'

  return (
    <div className='flex h-[580px] w-[400px] flex-col overflow-hidden bg-background text-foreground'>
      <header className='flex h-11 shrink-0 items-center justify-center border-b border-border bg-background/95 text-sm font-medium backdrop-blur'>
        {title}
      </header>

      <main ref={mainRef} className='scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-3'>
        <div className={tab === 'home' ? undefined : 'hidden'}>
          <HomeTab
            status={status}
            groups={groups}
            settings={settings}
            error={loadError}
            refreshing={refreshing}
            onRetry={refresh}
            onConfigure={() => selectTab('settings')}
            onOpen={openLink}
          />
        </div>

        {visited.includes('add') ? (
          <div className={tab === 'add' ? undefined : 'hidden'}>
            <AddTab
              settings={settings}
              groups={groups}
              pageUrl={page.url}
              pageTitle={page.title}
              onSaved={refresh}
              onConfigure={() => selectTab('settings')}
            />
          </div>
        ) : null}

        {visited.includes('import') ? (
          <div className={tab === 'import' ? undefined : 'hidden'}>
            <ImportTab
              settings={settings}
              groups={groups}
              onSaved={refresh}
              onConfigure={() => selectTab('settings')}
            />
          </div>
        ) : null}

        {visited.includes('settings') ? (
          <div className={tab === 'settings' ? undefined : 'hidden'}>
            <SettingsPanel onSaved={handleSettingsSaved} />
          </div>
        ) : null}
      </main>

      <nav className='grid shrink-0 grid-cols-4 border-t border-border bg-background'>
        {TABS.map(item => {
          const Icon = item.icon
          const active = item.key === tab
          return (
            <button
              key={item.key}
              type='button'
              onClick={() => selectTab(item.key)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex flex-col items-center gap-1 py-1.5 text-[11px] transition-colors',
                active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className='size-5' strokeWidth={active ? 2 : 1.6} />
              <span>{item.label}</span>
            </button>
          )
        })}
      </nav>
    </div>
  )
}
