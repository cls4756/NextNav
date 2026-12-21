import { isSavableUrl, titleFromUrl } from './nav'

export interface BrowserBookmarkNode {
  id: string
  title: string
  url?: string
  children?: BrowserBookmarkNode[]
}

interface BookmarkLink {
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

const MAX_TITLE_LENGTH = 128

function collapseText(raw: string | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeLinkTitle(raw: string | undefined, url: string): string {
  const title = collapseText(raw) || titleFromUrl(url)
  const chars = Array.from(title)
  return chars.length > MAX_TITLE_LENGTH ? chars.slice(0, MAX_TITLE_LENGTH).join('') : title
}

function toBookmarkEntry(node: BrowserBookmarkNode): BookmarkEntry | null {
  const url = node.url?.trim() ?? ''
  if (url) {
    if (!isSavableUrl(url)) return null
    return { kind: 'link', id: node.id, title: normalizeLinkTitle(node.title, url), url }
  }

  const children = (node.children ?? [])
    .map(toBookmarkEntry)
    .filter((entry): entry is BookmarkEntry => entry !== null)
  if (children.length === 0) return null
  return {
    kind: 'folder',
    id: node.id,
    name: collapseText(node.title) || '未命名目录',
    children,
  }
}

// 展开浏览器的匿名根节点，只保留含可导入链接的目录与链接。
export function buildBrowserBookmarkTree(nodes: BrowserBookmarkNode[]): BookmarkFolder | null {
  const entries: BookmarkEntry[] = []
  for (const node of nodes) {
    if (!node.url && !collapseText(node.title) && node.children) {
      for (const child of node.children) {
        const entry = toBookmarkEntry(child)
        if (entry) entries.push(entry)
      }
      continue
    }
    const entry = toBookmarkEntry(node)
    if (entry) entries.push(entry)
  }
  if (entries.length === 0) return null
  return { kind: 'folder', id: 'browser-bookmarks', name: '浏览器书签', children: entries }
}

export function collectBookmarkLinks(entry: BookmarkEntry): BookmarkLink[] {
  if (entry.kind === 'link') return [entry]
  return entry.children.flatMap(collectBookmarkLinks)
}

export function countBookmarkFolders(folder: BookmarkFolder): number {
  return folder.children.reduce(
    (count, entry) => count + (entry.kind === 'folder' ? 1 + countBookmarkFolders(entry) : 0),
    0,
  )
}

export function indexFolderLinks(root: BookmarkFolder): Map<string, string[]> {
  const index = new Map<string, string[]>()
  function visit(entry: BookmarkEntry): string[] {
    if (entry.kind === 'link') return [entry.id]
    const ids = entry.children.flatMap(visit)
    index.set(entry.id, ids)
    return ids
  }
  visit(root)
  return index
}

export function folderSelectionState(
  linkIds: readonly string[],
  selectedIds: ReadonlySet<string>,
): boolean | 'indeterminate' {
  if (linkIds.length === 0) return false
  let selected = 0
  for (const id of linkIds) {
    if (selectedIds.has(id)) selected += 1
  }
  if (selected === 0) return false
  return selected === linkIds.length ? true : 'indeterminate'
}
