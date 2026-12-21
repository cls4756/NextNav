import { ChevronRight, Folder, FolderInput, Loader2, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { browser } from 'wxt/browser'
import { Button, Card, Field, Select } from '../../../components/ui'
import { errorText } from '../../../lib/api'
import {
  buildBrowserBookmarkTree,
  collectBookmarkLinks,
  countBookmarkFolders,
  folderSelectionState,
  indexFolderLinks,
  type BookmarkEntry,
  type BookmarkFolder,
} from '../../../lib/bookmarks'
import { createAuthorizedApi } from '../../../lib/client'
import { cn } from '../../../lib/cn'
import { categoryOptions, groupCategoryOptions } from '../../../lib/nav'
import { isConfigured, type ExtensionSettings } from '../../../lib/settings'
import type { GroupDTO } from '../../../lib/types'

type Feedback = { kind: 'ok' | 'error'; text: string }
type PermissionState = 'checking' | 'required' | 'granted'

const BATCH_LIMIT = 5000

interface ImportTabProps {
  settings: ExtensionSettings | null
  groups: GroupDTO[]
  onSaved: () => void
  onConfigure: () => void
}

interface BookmarkRowsProps {
  entries: BookmarkEntry[]
  depth: number
  expandedIds: ReadonlySet<string>
  selectedIds: ReadonlySet<string>
  folderLinks: ReadonlyMap<string, string[]>
  onToggleFolder: (folderId: string) => void
  onSetLinks: (linkIds: readonly string[], checked: boolean) => void
}

function SelectionCheckbox({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean | 'indeterminate'
  disabled?: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <input
      type='checkbox'
      aria-label={label}
      checked={checked === true}
      disabled={disabled}
      ref={element => {
        if (element) element.indeterminate = checked === 'indeterminate'
      }}
      onChange={event => onChange(event.target.checked)}
      className='size-3.5 shrink-0 rounded border-input accent-primary'
    />
  )
}

function BookmarkRows({
  entries,
  depth,
  expandedIds,
  selectedIds,
  folderLinks,
  onToggleFolder,
  onSetLinks,
}: BookmarkRowsProps) {
  return (
    <>
      {entries.map(entry => {
        if (entry.kind === 'folder') {
          const expanded = expandedIds.has(entry.id)
          const linkIds = folderLinks.get(entry.id) ?? []
          const toggle = () => onToggleFolder(entry.id)
          return (
            <div key={entry.id}>
              <div
                className='flex items-center gap-1 rounded-md py-1.5 pr-2 transition-colors hover:bg-accent'
                style={{ paddingLeft: 4 + depth * 14 }}
              >
                <button
                  type='button'
                  onClick={toggle}
                  aria-label={`${expanded ? '折叠' : '展开'} ${entry.name}`}
                  className='flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground'
                >
                  <ChevronRight
                    className={cn('size-3.5 transition-transform duration-150', expanded && 'rotate-90')}
                  />
                </button>
                <SelectionCheckbox
                  checked={folderSelectionState(linkIds, selectedIds)}
                  disabled={linkIds.length === 0}
                  label={`选择目录 ${entry.name}`}
                  onChange={checked => onSetLinks(linkIds, checked)}
                />
                <button
                  type='button'
                  onClick={toggle}
                  className='flex min-w-0 flex-1 items-center gap-1.5 text-left'
                >
                  <Folder className='size-3.5 shrink-0 text-amber-500' />
                  <span className='truncate text-[12px] font-medium'>{entry.name}</span>
                  <span className='ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground'>
                    {linkIds.length}
                  </span>
                </button>
              </div>
              {expanded && entry.children.length > 0 ? (
                <BookmarkRows
                  entries={entry.children}
                  depth={depth + 1}
                  expandedIds={expandedIds}
                  selectedIds={selectedIds}
                  folderLinks={folderLinks}
                  onToggleFolder={onToggleFolder}
                  onSetLinks={onSetLinks}
                />
              ) : null}
            </div>
          )
        }

        return (
          <div
            key={entry.id}
            className='flex items-center gap-2 rounded-md py-1.5 pr-2 transition-colors hover:bg-accent'
            style={{ paddingLeft: 28 + depth * 14 }}
          >
            <SelectionCheckbox
              checked={selectedIds.has(entry.id)}
              label={`选择链接 ${entry.title}`}
              onChange={checked => onSetLinks([entry.id], checked)}
            />
            <div className='min-w-0 flex-1' title={entry.url}>
              <p className='truncate text-[12px]'>{entry.title}</p>
              <p className='truncate text-[11px] text-muted-foreground'>{entry.url}</p>
            </div>
          </div>
        )
      })}
    </>
  )
}

function importSummary(created: number, skipped: number): string {
  if (created === 0) return `所选 ${skipped} 条链接均已存在`
  if (skipped > 0) return `已导入 ${created} 条，跳过 ${skipped} 条重复链接`
  return `已导入 ${created} 条链接`
}

async function readBrowserBookmarks(): Promise<BookmarkFolder | null> {
  const nodes = await browser.bookmarks.getTree()
  return buildBrowserBookmarkTree(nodes)
}

export function ImportTab({ settings, groups, onSaved, onConfigure }: ImportTabProps) {
  const configured = Boolean(settings && isConfigured(settings))
  const options = useMemo(() => categoryOptions(groups), [groups])
  const optionGroups = useMemo(() => groupCategoryOptions(options), [options])
  const preferred = settings?.defaultCategoryId ?? null
  const hasCategories = options.length > 0

  const [permission, setPermission] = useState<PermissionState>('checking')
  const [categoryId, setCategoryId] = useState<number | null>(null)
  const [tree, setTree] = useState<BookmarkFolder | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  useEffect(() => {
    setCategoryId(previous =>
      previous && options.some(option => option.id === previous)
        ? previous
        : preferred && options.some(option => option.id === preferred)
          ? preferred
          : (options[0]?.id ?? null),
    )
  }, [options, preferred])

  useEffect(() => {
    if (!configured) return
    let cancelled = false
    void (async () => {
      let granted = false
      try {
        granted = await browser.permissions.contains({ permissions: ['bookmarks'] })
      } catch {
        granted = false
      }
      if (cancelled) return
      if (!granted) {
        setPermission('required')
        return
      }
      setPermission('granted')
      await loadBookmarks()
    })()
    return () => {
      cancelled = true
    }
    // 仅在已连接站点后检查一次权限。
  }, [configured])

  const allLinks = useMemo(() => (tree ? collectBookmarkLinks(tree) : []), [tree])
  const folderCount = useMemo(() => (tree ? countBookmarkFolders(tree) : 0), [tree])
  const folderLinks = useMemo(
    () => (tree ? indexFolderLinks(tree) : new Map<string, string[]>()),
    [tree],
  )
  const selectedLinks = useMemo(
    () => allLinks.filter(link => selectedIds.has(link.id)),
    [allLinks, selectedIds],
  )
  const allSelected = allLinks.length > 0 && selectedLinks.length === allLinks.length

  function applyTree(next: BookmarkFolder | null) {
    setTree(next)
    setSelectedIds(new Set())
    setExpandedIds(
      new Set(
        next
          ? next.children
              .filter((entry): entry is BookmarkFolder => entry.kind === 'folder')
              .map(entry => entry.id)
          : [],
      ),
    )
  }

  async function loadBookmarks() {
    setLoading(true)
    setFeedback(null)
    try {
      const next = await readBrowserBookmarks()
      applyTree(next)
      if (!next) setFeedback({ kind: 'error', text: '浏览器收藏夹中没有可导入的链接' })
    } catch {
      setFeedback({ kind: 'error', text: '读取浏览器书签失败，请检查扩展权限' })
    } finally {
      setLoading(false)
    }
  }

  async function handleAuthorize() {
    setFeedback(null)
    setLoading(true)
    try {
      const granted = await browser.permissions.request({ permissions: ['bookmarks'] })
      if (!granted) {
        setFeedback({ kind: 'error', text: '未获得书签读取权限' })
        return
      }
      setPermission('granted')
      await loadBookmarks()
    } catch {
      setFeedback({ kind: 'error', text: '无法申请书签读取权限' })
    } finally {
      setLoading(false)
    }
  }

  function toggleFolder(folderId: string) {
    setExpandedIds(current => {
      const next = new Set(current)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }

  function setLinks(linkIds: readonly string[], checked: boolean) {
    setSelectedIds(current => {
      const next = new Set(current)
      for (const id of linkIds) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  async function handleImport() {
    const current = settings
    if (!current || !isConfigured(current)) return
    if (!categoryId) {
      setFeedback({ kind: 'error', text: '请选择导入分类' })
      return
    }
    if (selectedLinks.length === 0) {
      setFeedback({ kind: 'error', text: '请选择至少一条链接' })
      return
    }

    setImporting(true)
    setFeedback(null)
    let created = 0
    let skipped = 0
    try {
      const api = await createAuthorizedApi(current)
      for (let start = 0; start < selectedLinks.length; start += BATCH_LIMIT) {
        const result = await api.batchCreateLinks(
          categoryId,
          selectedLinks.slice(start, start + BATCH_LIMIT).map(link => ({
            title: link.title,
            url: link.url,
          })),
        )
        created += result.createdCount
        skipped += result.skippedCount
      }
      onSaved()
      setSelectedIds(new Set())
      setFeedback({ kind: 'ok', text: importSummary(created, skipped) })
    } catch (error) {
      if (created > 0) onSaved()
      setFeedback({
        kind: 'error',
        text: created > 0 ? `已导入 ${created} 条，后续失败：${errorText(error)}` : errorText(error),
      })
    } finally {
      setImporting(false)
    }
  }

  if (!settings || !isConfigured(settings)) {
    return (
      <Card>
        <p className='text-[14px] font-medium'>尚未连接导航站</p>
        <p className='mt-1 text-[12px] text-muted-foreground'>连接后可直接导入当前浏览器书签。</p>
        <Button className='mt-3 w-full' onClick={onConfigure}>
          去设置
        </Button>
      </Card>
    )
  }

  if (permission === 'checking') {
    return (
      <div className='grid h-40 place-items-center'>
        <Loader2 className='size-5 animate-spin text-muted-foreground' />
      </div>
    )
  }

  if (permission === 'required') {
    return (
      <Card className='space-y-3'>
        <div>
          <p className='text-[14px] font-medium'>读取浏览器收藏夹</p>
          <p className='mt-1 text-[12px] leading-5 text-muted-foreground'>
            直接读取当前浏览器的书签，无需导出文件。首次使用需授权书签读取权限。
          </p>
        </div>
        <Button className='w-full' size='sm' onClick={handleAuthorize} disabled={loading}>
          {loading ? <Loader2 className='size-3.5 animate-spin' /> : <FolderInput className='size-3.5' />}
          读取浏览器书签
        </Button>
        {feedback ? <FeedbackText feedback={feedback} /> : null}
      </Card>
    )
  }

  return (
    <Card className='space-y-3'>
      {tree ? (
        <>
          <div className='flex items-center justify-between gap-2'>
            <div className='min-w-0'>
              <p className='text-sm font-semibold'>浏览器书签</p>
              <p className='text-[11px] text-muted-foreground'>
                {folderCount} 个目录 · {allLinks.length} 条链接
              </p>
            </div>
            <Button
              variant='ghost'
              size='sm'
              className='shrink-0'
              onClick={() => void loadBookmarks()}
              disabled={loading || importing}
            >
              {loading ? <Loader2 className='size-3.5 animate-spin' /> : <RefreshCw className='size-3.5' />}
              重新读取
            </Button>
          </div>

          <div className='space-y-1.5'>
            <div className='flex items-center justify-between gap-2'>
              <span className='text-sm font-medium'>选择链接</span>
              <div className='flex items-center gap-2 text-[11px] text-muted-foreground'>
                <span>
                  已选 {selectedLinks.length} / {allLinks.length}
                </span>
                <button
                  type='button'
                  disabled={allSelected}
                  onClick={() => setSelectedIds(new Set(allLinks.map(link => link.id)))}
                  className='underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-40'
                >
                  全选
                </button>
                <button
                  type='button'
                  disabled={selectedLinks.length === 0}
                  onClick={() => setSelectedIds(new Set())}
                  className='underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-40'
                >
                  清空
                </button>
              </div>
            </div>
            <div className='scrollbar-thin max-h-56 overflow-y-auto rounded-lg border bg-background p-1'>
              <BookmarkRows
                entries={tree.children}
                depth={0}
                expandedIds={expandedIds}
                selectedIds={selectedIds}
                folderLinks={folderLinks}
                onToggleFolder={toggleFolder}
                onSetLinks={setLinks}
              />
            </div>
          </div>
        </>
      ) : (
        <div className='rounded-lg border border-dashed px-3 py-6 text-center'>
          <p className='text-[12px] text-muted-foreground'>暂无可导入的浏览器书签</p>
          <Button
            className='mt-3'
            size='sm'
            variant='outline'
            onClick={() => void loadBookmarks()}
            disabled={loading}
          >
            {loading ? <Loader2 className='size-3.5 animate-spin' /> : <RefreshCw className='size-3.5' />}
            重新读取
          </Button>
        </div>
      )}

      <Field label='导入到' htmlFor='import-category' required>
        <Select
          id='import-category'
          value={categoryId ?? ''}
          onChange={event => setCategoryId(Number(event.target.value))}
          disabled={!optionGroups.length}
        >
          {optionGroups.length ? null : <option value=''>暂无分类</option>}
          {optionGroups.map(group => (
            <optgroup key={group.id} label={group.name}>
              {group.items.map(option => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
        {!hasCategories ? <p className='text-[11px] text-destructive'>请先创建分类</p> : null}
      </Field>

      <Button
        className='w-full'
        size='sm'
        onClick={() => void handleImport()}
        disabled={!tree || selectedLinks.length === 0 || !categoryId || !hasCategories || loading || importing}
      >
        {importing ? <Loader2 className='size-3.5 animate-spin' /> : <FolderInput className='size-3.5' />}
        {selectedLinks.length > 0 ? `导入 ${selectedLinks.length} 条` : '导入'}
      </Button>

      {feedback ? <FeedbackText feedback={feedback} /> : null}

      <p className='text-[11px] leading-5 text-muted-foreground'>
        链接写入所选分类，重复链接自动跳过。
      </p>
    </Card>
  )
}

function FeedbackText({ feedback }: { feedback: Feedback }) {
  return (
    <p
      className={
        feedback.kind === 'ok'
          ? 'text-[12px] text-emerald-600 dark:text-emerald-400'
          : 'text-[12px] text-destructive'
      }
    >
      {feedback.text}
    </p>
  )
}
