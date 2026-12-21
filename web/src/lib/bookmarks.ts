export interface BookmarkLink {
  kind: 'link'
  id: string
  title: string
  url: string
}

export interface BookmarkFolder {
  kind: 'folder'
  id: string
  name: string
  children: BookmarkEntry[]
}

export type BookmarkEntry = BookmarkLink | BookmarkFolder

interface ParseState {
  nextFolderId: number
  nextLinkId: number
}

function directChild(parent: Element, tagName: string): Element | null {
  return Array.from(parent.children).find((child) => child.tagName === tagName) ?? null
}

function normalizedText(element: Element): string {
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeBookmarkURL(raw: string | null): string | null {
  const value = raw?.trim() ?? ''
  if (!value) return null
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return value
  } catch {
    return null
  }
}

function fallbackBookmarkTitle(rawURL: string): string {
  try {
    return new URL(rawURL).hostname.replace(/^www\./, '') || rawURL
  } catch {
    return rawURL
  }
}

function appendAnchor(folder: BookmarkFolder, anchor: Element, state: ParseState): void {
  const url = normalizeBookmarkURL(anchor.getAttribute('href'))
  if (!url) return
  folder.children.push({
    kind: 'link',
    id: `bookmark-link-${state.nextLinkId++}`,
    title: normalizedText(anchor) || fallbackBookmarkTitle(url),
    url,
  })
}

function parseDefinitionList(dl: Element, folder: BookmarkFolder, state: ParseState): void {
  let pendingFolder: BookmarkFolder | null = null

  for (const child of Array.from(dl.children)) {
    if (child.tagName === 'DT') {
      const heading = directChild(child, 'H3')
      if (heading) {
        const subfolder: BookmarkFolder = {
          kind: 'folder',
          id: `bookmark-folder-${state.nextFolderId++}`,
          name: normalizedText(heading) || '未命名目录',
          children: [],
        }
        folder.children.push(subfolder)
        const nestedDL = directChild(child, 'DL')
        if (nestedDL) {
          parseDefinitionList(nestedDL, subfolder, state)
          pendingFolder = null
        } else {
          pendingFolder = subfolder
        }
        continue
      }

      const anchor = directChild(child, 'A')
      if (anchor) appendAnchor(folder, anchor, state)
      pendingFolder = null
      continue
    }

    if (!pendingFolder) continue
    if (child.tagName === 'DD' || child.tagName === 'DL') {
      const nestedDL = child.tagName === 'DL' ? child : directChild(child, 'DL')
      if (nestedDL) {
        parseDefinitionList(nestedDL, pendingFolder, state)
        pendingFolder = null
      }
    }
  }
}

// 解析 Netscape 书签导入文件；无 DL 结构时回退读取页面内全部链接。
export function parseBookmarkHTML(source: string): BookmarkFolder {
  const document = new DOMParser().parseFromString(source, 'text/html')
  const root: BookmarkFolder = {
    kind: 'folder',
    id: 'bookmark-root',
    name: '书签',
    children: [],
  }
  const state: ParseState = { nextFolderId: 1, nextLinkId: 1 }
  const rootDL = document.querySelector('dl')
  if (rootDL) {
    parseDefinitionList(rootDL, root, state)
  } else {
    for (const anchor of Array.from(document.querySelectorAll('a'))) {
      appendAnchor(root, anchor, state)
    }
  }
  return root
}

export function collectBookmarkLinks(entry: BookmarkEntry): BookmarkLink[] {
  if (entry.kind === 'link') return [entry]
  return entry.children.flatMap(collectBookmarkLinks)
}

export function countBookmarkFolders(folder: BookmarkFolder): number {
  return folder.children.reduce((count, entry) => {
    return count + (entry.kind === 'folder' ? 1 + countBookmarkFolders(entry) : 0)
  }, 0)
}
