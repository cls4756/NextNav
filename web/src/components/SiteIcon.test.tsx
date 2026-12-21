// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteIcon } from './SiteIcon'
import { CategoryIcon } from './CategoryIcon'
import { CategoryTreeSelect } from './CategoryTreeSelect'
import { SiteBrand } from './SiteBrand'
import { LinkForm } from './LinkDialog'
import { LinkCard } from './LinkCard'
import { CategoryContextMenu } from './CategoryContextMenu'
import { BookmarkImportForm } from './BookmarkImportDialog'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { api, type LinkDTO } from '@/lib/api'
import { collectBookmarkLinks, countBookmarkFolders, parseBookmarkHTML } from '@/lib/bookmarks'

const { cachedImages, failedImages } = vi.hoisted(() => ({
  cachedImages: new Set<string>(),
  failedImages: new Set<string>(),
}))

vi.mock('@/lib/image-loader', () => ({
  isImageCached: (url: string) => cachedImages.has(url),
  isImageFailed: (url: string) => failedImages.has(url),
  markImageCached: (url: string) => cachedImages.add(url),
  preloadImage: (url: string) => {
    if (failedImages.has(url)) return Promise.reject(new Error('icon load failed'))
    cachedImages.add(url)
    return Promise.resolve(url)
  },
}))

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = []
  targets: Element[] = []
  private callback: IntersectionObserverCallback

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
    MockIntersectionObserver.instances.push(this)
  }

  observe(target: Element) {
    this.targets.push(target)
  }

  unobserve(target: Element) {
    this.targets = this.targets.filter((item) => item !== target)
  }

  disconnect() {
    this.targets = []
  }

  intersect(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    )
  }
}

describe('编辑链接图标来源', () => {
  const link: LinkDTO = {
    id: 1, categoryId: 1, title: '站点', url: 'https://example.com',
    backupUrl: null, description: null, iconUrl: '/icons/old.png', iconPath: 'icons/old.png',
    customIconUrl: null, isPrivate: false, openInNewTab: null, skipCheck: false,
    status: 'unknown', sort: 10, lastCheckedAt: null,
  }
  const customURL = 'https://example.com/actual-logo.png'

  beforeEach(() => {
    cachedImages.clear()
    failedImages.clear()
    cachedImages.add('/icons/old.png')
    cachedImages.add(customURL)
    MockIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function renderForm() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={queryClient}>
        <LinkForm
          link={link}
          categories={[{ id: 1, name: '分类' }]}
          faviconServiceUrl='/api/favicon/{domain}'
          onSuccess={() => {}}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    )
  }

  it('填写图标链接后立即切换预览，保存时清除旧图标路径', async () => {
    const update = vi.spyOn(api, 'updateLink').mockResolvedValue({ ...link, iconUrl: customURL, iconPath: null })
    const { container } = renderForm()
    expect(container.querySelector('img[src="/icons/old.png"]')).not.toBeNull()
    fireEvent.change(screen.getByLabelText('图标链接', { selector: 'input' }), { target: { value: customURL } })
    await waitFor(() => expect(container.querySelector(`img[src="${customURL}"]`)).not.toBeNull())
    expect(container.querySelector('img[src="/icons/old.png"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(1, expect.objectContaining({
      iconUrl: customURL, iconPath: null,
    })))
  })

  it('自动获取尚未完成时填写图标链接，不被迟到的抓取结果覆盖', async () => {
    let finish!: (value: Awaited<ReturnType<typeof api.fetchMeta>>) => void
    vi.spyOn(api, 'fetchMeta').mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const update = vi.spyOn(api, 'updateLink').mockResolvedValue({ ...link, iconUrl: customURL, iconPath: null })
    const { container } = renderForm()
    fireEvent.click(screen.getByRole('button', { name: '自动获取' }))
    fireEvent.change(screen.getByLabelText('图标链接', { selector: 'input' }), { target: { value: customURL } })
    await act(async () => finish({
      resolvedUrl: link.url, host: 'example.com', title: '', description: '', iconPath: 'icons/fetched.png',
    }))
    expect(container.querySelector(`img[src="${customURL}"]`)).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(1, expect.objectContaining({
      iconUrl: customURL, iconPath: null,
    })))
  })
})

describe('SiteIcon 图标地址变化', () => {
  beforeEach(() => {
    cachedImages.clear()
    failedImages.clear()
    MockIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('iconUrl 变化后继续加载新图标，不卡在空白占位', async () => {
    const { container, rerender } = render(<SiteIcon name='阿里云' iconUrl='/icons/old.png' />)
    const initialNode = container.firstElementChild as Element

    MockIntersectionObserver.instances[0].intersect(initialNode)
    await waitFor(() => {
      expect(container.querySelector('img[src="/icons/old.png"]')).not.toBeNull()
    })

    await act(async () => {
      rerender(<SiteIcon name='阿里云' iconUrl='/icons/new.png' />)
    })

    const currentNode = container.firstElementChild as Element
    expect(currentNode.getAttribute('aria-hidden')).toBe('true')

    const observer = MockIntersectionObserver.instances.find((item) => item.targets.includes(currentNode))
    expect(observer).toBeDefined()

    observer!.intersect(currentNode)
    await waitFor(() => {
      expect(container.querySelector('img[src="/icons/new.png"]')).not.toBeNull()
    })
  })
})

describe('SiteIcon 加载失败降级', () => {
  beforeEach(() => {
    cachedImages.clear()
    failedImages.clear()
    MockIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('图标加载失败后按域名首字母降级', () => {
    const iconUrl = '/icons/broken.png'
    failedImages.add(iconUrl)

    const { container } = render(
      <SiteIcon name='阿里云' url='https://github.com/foo/bar' iconUrl={iconUrl} />
    )

    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('G')
  })
})

describe('CategoryIcon 图标解析', () => {
  afterEach(cleanup)

  it('存储的图标名解析为对应图标', () => {
    const { container } = render(<CategoryIcon icon='folder-tree' />)
    expect(container.querySelector('svg.lucide-folder-tree')).not.toBeNull()
  })

  it('旧图标名与无分隔符写法仍然可用', () => {
    const { container: legacy } = render(<CategoryIcon icon='mobile' />)
    expect(legacy.querySelector('svg.lucide-smartphone')).not.toBeNull()

    const { container: bare } = render(<CategoryIcon icon='PawPrint' />)
    expect(bare.querySelector('svg.lucide-paw-print')).not.toBeNull()
  })

  it('Emoji 原样渲染', () => {
    const { container } = render(<CategoryIcon icon='🚀' />)
    expect(container.textContent).toBe('🚀')
    expect(container.querySelector('svg')).toBeNull()
  })

  it('ZWJ 组合 Emoji 与键帽 Emoji 同样按 Emoji 渲染', () => {
    const { container: zwj } = render(<CategoryIcon icon='🧑‍💻' />)
    expect(zwj.textContent).toBe('🧑‍💻')

    const { container: keycap } = render(<CategoryIcon icon='1️⃣' />)
    expect(keycap.textContent).toBe('1️⃣')
    expect(keycap.querySelector('svg')).toBeNull()
  })

  it('未知图标名降级为默认文件夹', () => {
    const { container } = render(<CategoryIcon icon='not-exist-icon' />)
    expect(container.querySelector('svg.lucide-folder')).not.toBeNull()
  })
})

describe('CategoryTreeSelect 分类树选择', () => {
  const options = [
    { id: 1, name: '开发工具', children: [{ id: 2, name: '开发' }, { id: 3, name: '设计' }] },
    { id: 4, name: '生活' },
  ]

  afterEach(cleanup)

  it('选中父级时默认折叠子树，手动展开后可见子分类', () => {
    render(<CategoryTreeSelect value={1} onChange={() => {}} options={options} />)
    fireEvent.click(screen.getByRole('button', { name: '分类选择' }))

    const tree = screen.getByRole('tree')
    expect(within(tree).queryByText('开发')).toBeNull()

    fireEvent.click(within(tree).getByRole('button', { name: '展开开发工具' }))
    expect(within(screen.getByRole('tree')).getByText('开发')).toBeTruthy()
  })

  it('选中子级时默认展开其父级路径', () => {
    render(<CategoryTreeSelect value={2} onChange={() => {}} options={options} />)
    fireEvent.click(screen.getByRole('button', { name: '分类选择' }))

    expect(within(screen.getByRole('tree')).getByText('开发')).toBeTruthy()
  })

  it('选择子级回传子分类 id 并关闭面板', () => {
    const onChange = vi.fn()
    render(<CategoryTreeSelect value={2} onChange={onChange} options={options} />)
    fireEvent.click(screen.getByRole('button', { name: '分类选择' }))
    fireEvent.click(within(screen.getByRole('tree')).getByText('开发'))

    expect(onChange).toHaveBeenCalledWith(2)
    expect(screen.queryByRole('tree')).toBeNull()
  })

  it('父级与全部分类可直接选择', () => {
    const onChange = vi.fn()
    render(
      <CategoryTreeSelect
        value='all'
        onChange={onChange}
        options={options}
        allowAll
        placeholder='全部分类'
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '分类选择' }))

    const tree = screen.getByRole('tree')
    fireEvent.click(within(tree).getByText('开发工具'))
    expect(onChange).toHaveBeenCalledWith(1)
  })

  it('方向键展开子树，Esc 关闭面板', () => {
    render(<CategoryTreeSelect value={1} onChange={() => {}} options={options} />)
    fireEvent.click(screen.getByRole('button', { name: '分类选择' }))

    const tree = screen.getByRole('tree')
    const parent = within(tree).getByText('开发工具')
    fireEvent.focus(parent)
    fireEvent.keyDown(tree, { key: 'ArrowRight' })

    expect(within(screen.getByRole('tree')).getByText('开发')).toBeTruthy()
    fireEvent.keyDown(tree, { key: 'Escape' })
    expect(screen.queryByRole('tree')).toBeNull()
  })
})

describe('SiteBrand 展示方式', () => {
  afterEach(cleanup)

  it('图标加文字模式展示图标与站点文字', () => {
    render(
      <SiteBrand name='NextNav' logoUrl='/icons/logo.png' logoMode='text'>
        <span>管理控制台</span>
      </SiteBrand>,
    )
    expect(screen.getByRole('img', { name: 'NextNav' }).getAttribute('src')).toBe('/icons/logo.png')
    expect(screen.getByText('管理控制台')).toBeTruthy()
  })

  it('纯文字模式仅展示站点文字', () => {
    render(
      <SiteBrand name='NextNav' logoUrl='/icons/logo.png' logoMode='text_only'>
        <span>管理控制台</span>
      </SiteBrand>,
    )
    expect(screen.queryByRole('img', { name: 'NextNav' })).toBeNull()
    expect(screen.getByText('管理控制台')).toBeTruthy()
  })

  it('图片模式仅展示上传的图片', () => {
    render(
      <SiteBrand name='NextNav' logoUrl='/icons/logo.png' logoMode='image'>
        <span>管理控制台</span>
      </SiteBrand>,
    )
    expect(screen.getByRole('img', { name: 'NextNav' }).getAttribute('src')).toBe('/icons/logo.png')
    expect(screen.queryByText('管理控制台')).toBeNull()
  })

  it('图片模式未上传图片时展示默认图标与文字', () => {
    render(
      <SiteBrand name='NextNav' logoMode='image'>
        <span>管理控制台</span>
      </SiteBrand>,
    )
    expect(screen.getByRole('img', { name: 'NextNav' }).getAttribute('src')).toBe('/favicon.svg')
    expect(screen.getByText('管理控制台')).toBeTruthy()
  })
})

describe('移动端长按菜单', () => {
  const link: LinkDTO = {
    id: 1, categoryId: 1, title: '站点', url: 'https://example.com',
    backupUrl: null, description: null, iconUrl: null, isPrivate: false,
    openInNewTab: null, skipCheck: false, status: 'unknown', sort: 10, lastCheckedAt: null,
  }

  beforeEach(() => {
    cachedImages.clear()
    failedImages.clear()
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('链接长按打开自定义菜单，阻止原生菜单且长按后不跳转', () => {
    vi.useFakeTimers()
    const { container } = render(
      <LinkCard link={link} newTab={false} onShowQR={() => {}} />
    )
    const anchor = container.querySelector('a')!
    const contextMenuEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 160,
    })
    Object.defineProperty(contextMenuEvent, 'sourceCapabilities', {
      configurable: true,
      value: { firesTouchEvents: true },
    })

    fireEvent(anchor, contextMenuEvent)

    expect(contextMenuEvent.defaultPrevented).toBe(true)
    expect(screen.getByText('二维码')).toBeTruthy()

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(anchor, clickEvent)
    expect(clickEvent.defaultPrevented).toBe(true)
  })

  it('分类项长按弹出菜单后不触发点击跳转', () => {
    vi.useFakeTimers()
    const onClick = vi.fn()
    const { container } = render(
      <CategoryContextMenu onClick={onClick} onEdit={() => {}} onDelete={() => {}}>
        <span>分类</span>
      </CategoryContextMenu>
    )
    const trigger = container.firstElementChild as HTMLElement

    fireEvent.contextMenu(trigger, { clientX: 20, clientY: 30 })
    expect(screen.getByText('编辑分类')).toBeTruthy()
    fireEvent.click(trigger)
    expect(onClick).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    expect(onClick).toHaveBeenCalledOnce()
  })
})

const BOOKMARK_HTML = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>工作</H3>
  <DL><p>
    <DT><A HREF="https://a.example.com/path?x=1&amp;y=2">A &amp; B</A>
    <DT><H3>资料</H3>
    <DD>目录说明
    <DL><p>
      <DT><A HREF="https://b.example.com">B</A>
      <DT><A HREF="javascript:alert(1)">脚本</A>
    </DL><p>
  </DL><p>
  <DT><A HREF="https://root.example.com">根链接</A>
</DL><p>`

describe('浏览器书签解析', () => {
  it('解析嵌套目录并过滤非 HTTP 链接', () => {
    const root = parseBookmarkHTML(BOOKMARK_HTML)
    const folder = root.children[0]
    expect(folder.kind).toBe('folder')
    expect(countBookmarkFolders(root)).toBe(2)

    const links = collectBookmarkLinks(root)
    expect(links.map((link) => link.title)).toEqual(['A & B', 'B', '根链接'])
    expect(links[0].url).toBe('https://a.example.com/path?x=1&y=2')
  })
})

describe('书签导入表单', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('按目录勾选链接后提交批量导入', async () => {
    const batchCreate = vi.spyOn(api, 'batchCreateLinks').mockResolvedValue({
      createdCount: 2,
      skippedCount: 0,
    })
    const onSuccess = vi.fn()
    const onClose = vi.fn()
    const { container } = render(
      <BookmarkImportForm
        categories={[{ id: 1, name: '收藏夹' }]}
        onSuccess={onSuccess}
        onClose={onClose}
      />,
    )

    const file = new File([BOOKMARK_HTML], 'bookmarks.html', { type: 'text/html' })
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(BOOKMARK_HTML) })
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(screen.getByText('bookmarks.html')).toBeTruthy())
    fireEvent.click(screen.getByRole('checkbox', { name: '选择目录 工作' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '选择链接 根链接' }))
    fireEvent.click(screen.getByRole('button', { name: '导入 3 条' }))

    await waitFor(() => expect(batchCreate).toHaveBeenCalledWith(1, [
      { title: 'A & B', url: 'https://a.example.com/path?x=1&y=2' },
      { title: 'B', url: 'https://b.example.com' },
      { title: '根链接', url: 'https://root.example.com' },
    ]))
    expect(onSuccess).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })
})
