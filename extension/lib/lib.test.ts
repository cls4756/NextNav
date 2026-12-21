import { describe, expect, it, vi } from 'vitest'
import { ApiError, createApi, errorText } from './api'
import {
  buildBrowserBookmarkTree,
  collectBookmarkLinks,
  countBookmarkFolders,
  folderSelectionState,
  indexFolderLinks,
} from './bookmarks'
import { parseHomeCache } from './cache'
import {
  isEmptyAddDraft,
  isEmptySettingsDraft,
  parseAddDraft,
  parseSettingsDraft,
  restoreAddDraft,
} from './drafts'
import {
  buildLinkInput,
  categoryMoveOptions,
  categoryOptions,
  findCategoryTarget,
  findLink,
  groupCategoryOptions,
  isSavableUrl,
  resolveIcon,
  searchLinks,
  titleFromUrl,
} from './nav'
import {
  apiUrl,
  isConfigured,
  normalizeBaseUrl,
  parseConfigText,
  parseSettings,
  permissionOrigin,
} from './settings'
import type { GroupDTO } from './types'

function link(id: number, title: string, url: string, description: string | null = null) {
  return {
    id,
    title,
    url,
    description,
    iconUrl: null,
    categoryId: 1,
    isPrivate: false,
  }
}

function group(overrides: Partial<GroupDTO> = {}): GroupDTO {
  return {
    id: 1,
    name: '常用',
    isPrivate: false,
    links: [],
    categories: [],
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('normalizeBaseUrl', () => {
  it('补齐协议并去掉末尾斜杠', () => {
    expect(normalizeBaseUrl('nav.example.com/')).toBe('http://nav.example.com')
    expect(normalizeBaseUrl('  https://nav.example.com//  ')).toBe('https://nav.example.com')
  })

  it('保留反向代理子路径', () => {
    expect(normalizeBaseUrl('https://example.com/nav///')).toBe('https://example.com/nav')
  })

  it('拒绝空值与非法协议', () => {
    expect(normalizeBaseUrl('')).toBe('')
    expect(normalizeBaseUrl('   ')).toBe('')
    expect(normalizeBaseUrl('ftp://example.com')).toBe('')
    expect(normalizeBaseUrl('http://')).toBe('')
  })
})

describe('permissionOrigin', () => {
  it('按主机生成匹配模式，端口被忽略', () => {
    expect(permissionOrigin('https://nav.example.com:8443/path')).toBe('https://nav.example.com/*')
  })

  it('地址无效时返回 null', () => {
    expect(permissionOrigin('')).toBeNull()
  })
})

describe('parseSettings', () => {
  it('收敛脏数据', () => {
    expect(parseSettings({ baseUrl: 'https://a.com/', token: '  t  ', defaultCategoryId: '3' })).toEqual({
      baseUrl: 'https://a.com',
      token: 't',
      defaultCategoryId: 3,
    })
  })

  it('丢弃非法分类 ID 与缺失字段', () => {
    expect(parseSettings({ defaultCategoryId: 0 })).toEqual({
      baseUrl: '',
      token: '',
      defaultCategoryId: null,
    })
    expect(parseSettings(null)).toEqual({ baseUrl: '', token: '', defaultCategoryId: null })
  })
})

describe('parseHomeCache', () => {
  const groups: GroupDTO[] = [group({ id: 1 })]
  const cache = { fetchedAt: 1_700_000_000_000, baseUrl: 'https://a.com', groups }

  it('站点一致时返回缓存', () => {
    expect(parseHomeCache(cache, 'https://a.com')).toEqual(cache)
  })

  it('切换站点后不再复用旧缓存', () => {
    expect(parseHomeCache(cache, 'https://b.com')).toBeNull()
  })

  it('丢弃旧格式与损坏数据', () => {
    expect(parseHomeCache({ fetchedAt: 1, data: { groups } }, 'https://a.com')).toBeNull()
    expect(parseHomeCache({ ...cache, groups: null }, 'https://a.com')).toBeNull()
    expect(parseHomeCache(null, 'https://a.com')).toBeNull()
  })
})

describe('isConfigured', () => {
  it('地址或令牌缺失时视为未配置', () => {
    expect(isConfigured({ baseUrl: '', token: 't', defaultCategoryId: null })).toBe(false)
    expect(isConfigured({ baseUrl: 'https://a.com', token: ' ', defaultCategoryId: null })).toBe(false)
    expect(isConfigured({ baseUrl: 'https://a.com', token: 't', defaultCategoryId: null })).toBe(true)
  })
})

describe('parseConfigText', () => {
  const token = 'abcdefghijklmnopqrstuvwxyz012345'

  it('识别「地址 + 令牌」整段文本', () => {
    expect(parseConfigText(`https://nav.example.com/ ${token}`)).toEqual({
      baseUrl: 'https://nav.example.com',
      token,
    })
  })

  it('容忍中文标点与说明文字', () => {
    expect(parseConfigText(`地址：https://nav.example.com。令牌：${token}`)).toEqual({
      baseUrl: 'https://nav.example.com',
      token,
    })
  })

  it('单项复制时只填对应字段', () => {
    expect(parseConfigText(token)).toEqual({ baseUrl: '', token })
    expect(parseConfigText('https://nav.example.com')).toEqual({
      baseUrl: 'https://nav.example.com',
      token: '',
    })
  })

  it('不会把地址中的长路径当成令牌', () => {
    expect(parseConfigText('https://nav.example.com/a-very-long-path-segment')).toEqual({
      baseUrl: 'https://nav.example.com/a-very-long-path-segment',
      token: '',
    })
  })

  it('空文本不产生任何值', () => {
    expect(parseConfigText('   ')).toEqual({ baseUrl: '', token: '' })
  })
})

describe('草稿解析', () => {
  it('保留原始输入，不做地址归一化', () => {
    expect(parseSettingsDraft({ baseUrl: 'nav.exa', token: ' 12 ', defaultCategoryId: '4' })).toEqual({
      baseUrl: 'nav.exa',
      token: ' 12 ',
      defaultCategoryId: 4,
    })
  })

  it('丢弃非法输入与非法分类 ID', () => {
    expect(parseSettingsDraft({ baseUrl: 1, token: null, defaultCategoryId: 0 })).toEqual({
      baseUrl: '',
      token: '',
      defaultCategoryId: null,
    })
    expect(parseSettingsDraft(null)).toBeNull()
  })

  it('空草稿不参与恢复', () => {
    expect(isEmptySettingsDraft({ baseUrl: ' ', token: '', defaultCategoryId: null })).toBe(true)
    expect(isEmptySettingsDraft({ baseUrl: '', token: 't', defaultCategoryId: null })).toBe(false)
  })

  it('添加链接草稿保留链接、描述、分类与私有勾选', () => {
    expect(
      parseAddDraft({
        url: 'https://a.com',
        title: '标题',
        description: '简介',
        categoryId: '2',
        isPrivate: true,
        prefillUrl: 'https://a.com',
        prefillTitle: '标题',
      }),
    ).toEqual({
      url: 'https://a.com',
      title: '标题',
      description: '简介',
      categoryId: 2,
      isPrivate: true,
      prefillUrl: 'https://a.com',
      prefillTitle: '标题',
    })
    const empty = {
      url: '',
      title: '',
      description: '',
      categoryId: null,
      isPrivate: false,
      prefillUrl: '',
      prefillTitle: '',
    }
    expect(isEmptyAddDraft(empty)).toBe(true)
    expect(isEmptyAddDraft({ ...empty, description: '简介' })).toBe(false)
    expect(isEmptyAddDraft({ ...empty, categoryId: 3 })).toBe(false)
    expect(isEmptyAddDraft({ ...empty, isPrivate: true })).toBe(false)
  })

  it('换页面时按自动带入内容是否被改动决定刷新或保留', () => {
    const draft = {
      url: 'https://old.test',
      title: '旧页面',
      description: '旧描述',
      categoryId: 2,
      isPrivate: false,
      prefillUrl: 'https://old.test',
      prefillTitle: '旧页面',
    }
    // 同一页面：保留用户输入
    expect(restoreAddDraft(draft, 'https://old.test')).toBe('restore')
    // 换页面且未改动：用新页面信息覆盖
    expect(restoreAddDraft(draft, 'https://new.test')).toBe('refresh')
    // 换页面但用户改过网址或标题：保留草稿
    expect(restoreAddDraft({ ...draft, url: 'https://typed.test' }, 'https://new.test')).toBe('restore')
    expect(restoreAddDraft({ ...draft, title: '改过的标题' }, 'https://new.test')).toBe('restore')
  })
})

describe('apiUrl', () => {
  it('拼接归一化后的地址与接口路径', () => {
    expect(apiUrl('https://a.com/', '/api/home')).toBe('https://a.com/api/home')
    expect(apiUrl('https://a.com/nav', 'api/home')).toBe('https://a.com/nav/api/home')
  })
})

describe('categoryOptions', () => {
  const sample: GroupDTO[] = [
    group({
      id: 1,
      name: '常用',
      links: [link(1, '站内', 'https://a.com')],
      categories: [{ id: 2, name: '开发', isPrivate: true, links: [] }],
    }),
  ]

  it('一级分组自身排在子分类之前', () => {
    expect(categoryOptions(sample)).toEqual([
      { id: 1, name: '常用', groupId: 1, groupName: '常用' },
      { id: 2, name: '开发', groupId: 1, groupName: '常用' },
    ])
  })

  it('按分组聚合后可直接渲染 optgroup', () => {
    expect(groupCategoryOptions(categoryOptions(sample))).toEqual([
      {
        id: 1,
        name: '常用',
        items: [
          { id: 1, name: '常用', groupId: 1, groupName: '常用' },
          { id: 2, name: '开发', groupId: 1, groupName: '常用' },
        ],
      },
    ])
  })

  it('不同分组的同名分类不会被合并', () => {
    const groups: GroupDTO[] = [
      group({ id: 1, name: '常用' }),
      group({ id: 3, name: '常用', categories: [{ id: 4, name: '文档', isPrivate: false, links: [] }] }),
    ]
    expect(groupCategoryOptions(categoryOptions(groups)).map(item => item.id)).toEqual([1, 3])
  })
})

describe('findLink', () => {
  const groups: GroupDTO[] = [
    group({
      id: 1,
      links: [link(1, '站内', 'https://a.com')],
      categories: [{ id: 2, name: '开发', isPrivate: false, links: [link(2, 'GitHub', 'https://github.com')] }],
    }),
  ]

  it('在一级与二级分类中查找链接', () => {
    expect(findLink(groups, 1)?.title).toBe('站内')
    expect(findLink(groups, 2)?.title).toBe('GitHub')
    expect(findLink(groups, 99)).toBeNull()
  })
})

describe('findCategoryTarget', () => {
  const groups: GroupDTO[] = [
    group({
      id: 1,
      name: '常用',
      links: [link(1, '站内', 'https://a.com')],
      categories: [
        {
          id: 2,
          name: '开发',
          isPrivate: true,
          links: [link(2, 'GitHub', 'https://github.com'), link(3, 'MDN', 'https://developer.mozilla.org')],
        },
      ],
    }),
    group({ id: 3, name: '其他' }),
  ]

  it('一级分类汇总自身与子分类的 id 和链接数', () => {
    expect(findCategoryTarget(groups, 1)).toEqual({
      id: 1,
      name: '常用',
      isPrivate: false,
      isRoot: true,
      familyIds: [1, 2],
      linkCount: 3,
    })
  })

  it('子分类只统计自身', () => {
    expect(findCategoryTarget(groups, 2)).toMatchObject({ isRoot: false, familyIds: [2], linkCount: 2 })
  })

  it('未知分类返回 null', () => {
    expect(findCategoryTarget(groups, 99)).toBeNull()
  })

  it('迁移目标排除被删分类及其子分类', () => {
    const target = findCategoryTarget(groups, 1)!
    expect(categoryMoveOptions(groups, target).map(option => option.id)).toEqual([3])
  })

  it('删除子分类时父分组与其他分组都可接收链接', () => {
    const target = findCategoryTarget(groups, 2)!
    expect(categoryMoveOptions(groups, target).map(option => option.id)).toEqual([1, 3])
  })
})

describe('searchLinks', () => {
  const groups: GroupDTO[] = [
    group({
      id: 1,
      name: '常用',
      links: [link(1, 'GitHub', 'https://github.com')],
      categories: [
        {
          id: 2,
          name: '文档',
          isPrivate: false,
          links: [link(2, 'MDN', 'https://developer.mozilla.org', 'Web 开发参考')],
        },
      ],
    }),
  ]

  it('空关键词不返回结果', () => {
    expect(searchLinks(groups, '   ')).toEqual([])
  })

  it('命中标题、网址与描述，并带上所属分类名', () => {
    expect(searchLinks(groups, 'github').map(hit => hit.link.id)).toEqual([1])
    expect(searchLinks(groups, 'mozilla').map(hit => hit.link.id)).toEqual([2])
    expect(searchLinks(groups, '开发参考')).toEqual([
      expect.objectContaining({ categoryName: '文档', link: expect.objectContaining({ id: 2 }) }),
    ])
  })

  it('按上限截断结果', () => {
    const many = group({
      links: Array.from({ length: 5 }, (_, index) => link(index + 1, `站点 ${index + 1}`, 'https://a.com')),
    })
    expect(searchLinks([many], '站点', 3)).toHaveLength(3)
  })
})

describe('isSavableUrl', () => {
  it('只接受 http 与 https 页面', () => {
    expect(isSavableUrl('https://example.com/a')).toBe(true)
    expect(isSavableUrl('http://example.com')).toBe(true)
    expect(isSavableUrl('chrome://extensions')).toBe(false)
    expect(isSavableUrl('about:blank')).toBe(false)
    expect(isSavableUrl('不是地址')).toBe(false)
    expect(isSavableUrl(undefined)).toBe(false)
  })
})

describe('浏览器书签树', () => {
  const tree = buildBrowserBookmarkTree([
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            { id: 'l1', title: '  GitHub  ', url: 'https://github.com' },
            { id: 'l2', title: '', url: 'https://www.example.com/path' },
            { id: 'l3', title: '内部页', url: 'chrome://extensions' },
            {
              id: '2',
              title: '开发',
              children: [
                { id: 'l4', title: '长标题'.repeat(60), url: 'https://developer.mozilla.org' },
                { id: 'l5', title: '脚本', url: 'javascript:alert(1)' },
              ],
            },
            {
              id: '3',
              title: '空目录',
              children: [{ id: 'l6', title: '本地', url: 'file:///tmp/a' }],
            },
          ],
        },
      ],
    },
  ])

  it('展开匿名根节点并过滤无效链接与空目录', () => {
    expect(tree).toEqual({
      kind: 'folder',
      id: 'browser-bookmarks',
      name: '浏览器书签',
      children: [
        {
          kind: 'folder',
          id: '1',
          name: '书签栏',
          children: [
            { kind: 'link', id: 'l1', title: 'GitHub', url: 'https://github.com' },
            { kind: 'link', id: 'l2', title: 'example.com', url: 'https://www.example.com/path' },
            {
              kind: 'folder',
              id: '2',
              name: '开发',
              children: [
                {
                  kind: 'link',
                  id: 'l4',
                  title: '长标题'.repeat(43).slice(0, 128),
                  url: 'https://developer.mozilla.org',
                },
              ],
            },
          ],
        },
      ],
    })
  })

  it('补全可导入链接并建立目录链接索引', () => {
    expect(tree).not.toBeNull()
    const links = collectBookmarkLinks(tree!)
    expect(links.map(link => link.id)).toEqual(['l1', 'l2', 'l4'])
    expect(Array.from(links[2]!.title)).toHaveLength(128)
    expect(countBookmarkFolders(tree!)).toBe(2)

    const index = indexFolderLinks(tree!)
    expect(index.get('1')).toEqual(['l1', 'l2', 'l4'])
    expect(index.get('2')).toEqual(['l4'])
    expect(index.has('3')).toBe(false)
  })

  it('目录勾选态区分全选、部分选中与未选中', () => {
    const ids = ['a', 'b']
    expect(folderSelectionState(ids, new Set())).toBe(false)
    expect(folderSelectionState(ids, new Set(['a']))).toBe('indeterminate')
    expect(folderSelectionState(ids, new Set(['a', 'b']))).toBe(true)
    expect(folderSelectionState([], new Set(['a']))).toBe(false)
  })

  it('没有可导入链接时返回空', () => {
    expect(
      buildBrowserBookmarkTree([
        { id: 'root', title: '', children: [{ id: 'x', title: '扩展页', url: 'about:blank' }] },
      ]),
    ).toBeNull()
  })
})

describe('titleFromUrl', () => {
  it('取域名并去掉 www 前缀', () => {
    expect(titleFromUrl('https://www.github.com/foo/bar')).toBe('github.com')
  })
})

describe('buildLinkInput', () => {
  const meta = {
    resolvedUrl: 'https://www.github.com/nextnav',
    host: 'github.com',
    title: 'GitHub',
    description: '代码托管平台',
    iconPath: 'icons/asset/aa/bb/abcdef0123456789.png',
  }

  it('抓取成功时补齐标题、描述与本地图标', () => {
    expect(buildLinkInput({ categoryId: 3, url: 'https://github.com' }, meta)).toEqual({
      categoryId: 3,
      title: 'GitHub',
      url: 'https://www.github.com/nextnav',
      description: '代码托管平台',
      iconPath: 'icons/asset/aa/bb/abcdef0123456789.png',
      isPrivate: false,
    })
  })

  it('手填内容优先，抓取失败时图标留空', () => {
    expect(
      buildLinkInput({ categoryId: 3, url: 'https://github.com', title: '自定标题', description: '备注' }, null),
    ).toEqual({
      categoryId: 3,
      title: '自定标题',
      url: 'https://github.com',
      description: '备注',
      iconPath: null,
      isPrivate: false,
    })
  })

  it('勾选私有时提交私有标记', () => {
    expect(buildLinkInput({ categoryId: 3, url: 'https://github.com', isPrivate: true })).toMatchObject({
      isPrivate: true,
    })
  })

  it('未填标题时按域名兜底', () => {
    expect(buildLinkInput({ categoryId: 1, url: 'https://www.github.com/a' }).title).toBe('github.com')
  })
})

describe('resolveIcon', () => {
  it('相对路径补齐服务地址', () => {
    expect(resolveIcon('https://a.com/', '/icons/x.png')).toEqual({
      kind: 'image',
      value: 'https://a.com/icons/x.png',
    })
  })

  it('绝对地址原样返回，字符占位降级为文字', () => {
    expect(resolveIcon('https://a.com', 'https://cdn.x/y.png')).toEqual({
      kind: 'image',
      value: 'https://cdn.x/y.png',
    })
    expect(resolveIcon('https://a.com', '阿')).toEqual({ kind: 'text', value: '阿' })
    expect(resolveIcon('https://a.com', null)).toBeNull()
  })
})

describe('createApi', () => {
  it('拒绝非法地址与空令牌', () => {
    expect(() => createApi({ baseUrl: '', token: 't' })).toThrow(ApiError)
    expect(() => createApi({ baseUrl: 'https://a.com', token: ' ' })).toThrow('未填写 API 令牌')
  })

  it('请求携带 Bearer 令牌且不发送 Cookie', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ auth: 'admin' }))
    const api = createApi({ baseUrl: 'https://a.com/', token: 'secret', fetchImpl })

    await expect(api.me()).resolves.toEqual({ auth: 'admin' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://a.com/api/me')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer secret' })
    expect(init.credentials).toBe('omit')
  })

  it('创建链接时提交 JSON 正文', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ id: 1 }, 201))
    const api = createApi({ baseUrl: 'https://a.com', token: 'secret', fetchImpl })

    await api.createLink({ categoryId: 2, title: '示例', url: 'https://example.com' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://a.com/api/links')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' })
    expect(JSON.parse(String(init.body))).toEqual({
      categoryId: 2,
      title: '示例',
      url: 'https://example.com',
    })
  })

  it('批量创建链接时提交分类与链接列表', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ createdCount: 2, skippedCount: 1 }))
    const api = createApi({ baseUrl: 'https://a.com', token: 'secret', fetchImpl })

    await expect(
      api.batchCreateLinks(3, [
        { title: 'GitHub', url: 'https://github.com' },
        { title: 'MDN', url: 'https://developer.mozilla.org' },
      ]),
    ).resolves.toEqual({ createdCount: 2, skippedCount: 1 })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://a.com/api/links/batch-create')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      categoryId: 3,
      links: [
        { title: 'GitHub', url: 'https://github.com' },
        { title: 'MDN', url: 'https://developer.mozilla.org' },
      ],
    })
  })

  it('保留服务端错误码与说明', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: { code: 'duplicate_link', message: '该分类下已存在相同链接' } }, 409),
    )
    const api = createApi({ baseUrl: 'https://a.com', token: 'secret', fetchImpl })

    await expect(api.createLink({ categoryId: 1, title: 't', url: 'https://a.com' })).rejects.toMatchObject({
      status: 409,
      code: 'duplicate_link',
      message: '该分类下已存在相同链接',
    })
  })

  it('令牌失效时给出可操作提示', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 401))
    const api = createApi({ baseUrl: 'https://a.com', token: 'secret', fetchImpl })

    await expect(api.me()).rejects.toMatchObject({ status: 401, code: 'unknown' })
    await expect(api.me().catch(error => errorText(error))).resolves.toBe('令牌无效或已失效，请在扩展设置中更新')
  })

  it('网络异常统一转换为 ApiError', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const api = createApi({ baseUrl: 'https://a.com', token: 'secret', fetchImpl })

    await expect(api.home()).rejects.toMatchObject({ code: 'network_error' })
  })
})
