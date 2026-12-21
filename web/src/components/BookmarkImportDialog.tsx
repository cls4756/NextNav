import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, FileText, Folder, Upload } from 'lucide-react'
import { api } from '@/lib/api'
import {
  collectBookmarkLinks,
  countBookmarkFolders,
  parseBookmarkHTML,
  type BookmarkEntry,
  type BookmarkFolder,
} from '@/lib/bookmarks'
import { flattenCategoryTree, type CategoryTreeNode } from '@/lib/category-tree'
import { notifyError, notifySuccess } from '@/lib/toast'
import { cn, hostOf } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field } from '@/components/Field'
import { CategoryTreeSelect } from '@/components/CategoryTreeSelect'

const MAX_BOOKMARK_FILE_BYTES = 50 << 20

interface BookmarkImportFormProps {
  categories: CategoryTreeNode[]
  defaultCategoryId?: number
  onSuccess: () => void
  onClose: () => void
}

interface BookmarkImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  categories: CategoryTreeNode[]
  defaultCategoryId?: number
  onSuccess: () => void
}

interface BookmarkTreeRowsProps {
  entries: BookmarkEntry[]
  depth: number
  expandedIds: ReadonlySet<string>
  selectedIds: ReadonlySet<string>
  folderLinks: ReadonlyMap<string, string[]>
  onToggleFolder: (folderId: string) => void
  onSetLinks: (linkIds: string[], checked: boolean) => void
}

function folderSelectionState(
  linkIds: string[],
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

function BookmarkTreeRows({
  entries,
  depth,
  expandedIds,
  selectedIds,
  folderLinks,
  onToggleFolder,
  onSetLinks,
}: BookmarkTreeRowsProps) {
  return (
    <>
      {entries.map((entry) => {
        if (entry.kind === 'folder') {
          const expanded = expandedIds.has(entry.id)
          const linkIds = folderLinks.get(entry.id) ?? []
          const toggle = () => onToggleFolder(entry.id)
          return (
            <div key={entry.id}>
              <div
                className='flex items-center gap-1 rounded-lg py-1.5 pr-2 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/60'
                style={{ paddingLeft: 4 + depth * 16 }}
              >
                {entry.children.length > 0 ? (
                  <button
                    type='button'
                    onClick={toggle}
                    aria-label={`${expanded ? '折叠' : '展开'} ${entry.name}`}
                    className='flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition hover:text-foreground'
                  >
                    <ChevronRight
                      className={cn('size-3.5 transition-transform duration-150', expanded && 'rotate-90')}
                    />
                  </button>
                ) : (
                  <span className='size-5 shrink-0' />
                )}
                <Checkbox
                  checked={folderSelectionState(linkIds, selectedIds)}
                  disabled={linkIds.length === 0}
                  onCheckedChange={(checked) => onSetLinks(linkIds, checked === true)}
                  aria-label={`选择目录 ${entry.name}`}
                />
                <button
                  type='button'
                  onClick={toggle}
                  disabled={entry.children.length === 0}
                  className='flex min-w-0 flex-1 items-center gap-1.5 text-left'
                >
                  <Folder className='size-3.5 shrink-0 text-amber-500' />
                  <span className='truncate text-xs font-medium text-zinc-700 dark:text-zinc-200'>
                    {entry.name}
                  </span>
                  <span className='ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground'>
                    {linkIds.length}
                  </span>
                </button>
              </div>
              {expanded && entry.children.length > 0 && (
                <BookmarkTreeRows
                  entries={entry.children}
                  depth={depth + 1}
                  expandedIds={expandedIds}
                  selectedIds={selectedIds}
                  folderLinks={folderLinks}
                  onToggleFolder={onToggleFolder}
                  onSetLinks={onSetLinks}
                />
              )}
            </div>
          )
        }

        return (
          <div
            key={entry.id}
            className='flex items-center gap-2 rounded-lg py-1.5 pr-2 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/60'
            style={{ paddingLeft: 30 + depth * 16 }}
          >
            <Checkbox
              checked={selectedIds.has(entry.id)}
              onCheckedChange={(checked) => onSetLinks([entry.id], checked === true)}
              aria-label={`选择链接 ${entry.title}`}
            />
            <div className='min-w-0 flex-1' title={entry.url}>
              <p className='truncate text-xs text-zinc-700 dark:text-zinc-200'>{entry.title}</p>
              <p className='truncate text-[11px] text-muted-foreground'>{hostOf(entry.url)}</p>
            </div>
          </div>
        )
      })}
    </>
  )
}

export function BookmarkImportForm({
  categories,
  defaultCategoryId,
  onSuccess,
  onClose,
}: BookmarkImportFormProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const flatCategories = useMemo(() => flattenCategoryTree(categories), [categories])
  const [categoryId, setCategoryId] = useState(() => defaultCategoryId || flatCategories[0]?.id || 0)
  const [tree, setTree] = useState<BookmarkFolder | null>(null)
  const [fileName, setFileName] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [parsing, setParsing] = useState(false)
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    setCategoryId((current) => {
      if (flatCategories.some((item) => item.id === current)) return current
      if (defaultCategoryId && flatCategories.some((item) => item.id === defaultCategoryId)) {
        return defaultCategoryId
      }
      return flatCategories[0]?.id ?? 0
    })
  }, [defaultCategoryId, flatCategories])

  const allLinks = useMemo(() => (tree ? collectBookmarkLinks(tree) : []), [tree])
  const folderCount = useMemo(() => (tree ? countBookmarkFolders(tree) : 0), [tree])
  const folderLinks = useMemo(() => {
    const map = new Map<string, string[]>()
    if (!tree) return map

    function index(entry: BookmarkEntry): string[] {
      if (entry.kind === 'link') return [entry.id]
      const ids = entry.children.flatMap(index)
      map.set(entry.id, ids)
      return ids
    }

    index(tree)
    return map
  }, [tree])

  const selectedLinks = useMemo(
    () => allLinks.filter((link) => selectedIds.has(link.id)),
    [allLinks, selectedIds],
  )
  const allSelected = allLinks.length > 0 && selectedIds.size === allLinks.length
  const hasCategories = flatCategories.length > 0

  function toggleFolder(folderId: string) {
    setExpandedIds((current) => {
      const next = new Set(current)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }

  function setLinks(linkIds: string[], checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current)
      for (const id of linkIds) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  async function loadFile(file: File) {
    if (file.size > MAX_BOOKMARK_FILE_BYTES) {
      notifyError('书签文件不能超过 50 MB')
      return
    }
    setParsing(true)
    try {
      const parsed = parseBookmarkHTML(await file.text())
      if (collectBookmarkLinks(parsed).length === 0) {
        setTree(null)
        setFileName('')
        setSelectedIds(new Set())
        setExpandedIds(new Set())
        notifyError('文件中没有可导入的链接')
        return
      }
      setTree(parsed)
      setFileName(file.name)
      setSelectedIds(new Set())
      setExpandedIds(
        new Set(parsed.children.filter((entry) => entry.kind === 'folder').map((entry) => entry.id)),
      )
    } catch (err) {
      notifyError(err, '解析书签文件失败')
    } finally {
      setParsing(false)
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!categoryId || selectedLinks.length === 0) return

    setImporting(true)
    try {
      const result = await api.batchCreateLinks(
        categoryId,
        selectedLinks.map((link) => ({ title: link.title, url: link.url })),
      )
      onSuccess()
      onClose()
      if (result.createdCount === 0) {
        notifySuccess(`所选 ${result.skippedCount} 条链接均已存在`)
      } else if (result.skippedCount > 0) {
        notifySuccess(`已导入 ${result.createdCount} 条，跳过 ${result.skippedCount} 条重复链接`)
      } else {
        notifySuccess(`已导入 ${result.createdCount} 条链接`)
      }
    } catch (err) {
      notifyError(err, '导入链接失败')
    } finally {
      setImporting(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className='space-y-4 pt-1'>
      <p className='rounded-lg bg-zinc-50 px-3 py-2 text-[11px] leading-5 text-muted-foreground dark:bg-zinc-900/60'>
        使用 NextNav 收藏助手扩展可直接读取当前浏览器书签，无需导出文件。
      </p>

      <input
        id='bookmark-import-file'
        ref={fileInputRef}
        type='file'
        accept='.html,.htm,text/html'
        className='hidden'
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void loadFile(file)
        }}
      />

      <Field label='书签文件' htmlFor='bookmark-import-file'>
        {tree ? (
          <div className='flex items-center justify-between gap-3 rounded-xl border bg-zinc-50 px-3 py-2 dark:bg-zinc-900/60'>
            <div className='flex min-w-0 items-center gap-2'>
              <FileText className='size-4 shrink-0 text-zinc-400' />
              <div className='min-w-0'>
                <p className='truncate text-xs font-medium text-zinc-700 dark:text-zinc-200'>{fileName}</p>
                <p className='text-[11px] text-muted-foreground'>
                  {folderCount} 个目录 · {allLinks.length} 条链接
                </p>
              </div>
            </div>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              disabled={parsing || importing}
              onClick={() => fileInputRef.current?.click()}
            >
              {parsing ? '解析中...' : '更换'}
            </Button>
          </div>
        ) : (
          <div className='rounded-xl border border-dashed border-zinc-200 px-4 py-5 text-center dark:border-zinc-800'>
            <p className='text-xs text-muted-foreground'>Chrome、Edge、Firefox 导出的 HTML 书签文件</p>
            <Button
              type='button'
              size='sm'
              disabled={parsing}
              onClick={() => fileInputRef.current?.click()}
              className='mt-3 gap-1.5'
            >
              <Upload className='size-3.5' />
              <span>{parsing ? '解析中...' : '选择文件'}</span>
            </Button>
          </div>
        )}
      </Field>

      <Field label='导入到' htmlFor='bookmark-import-category'>
        <CategoryTreeSelect
          id='bookmark-import-category'
          value={categoryId}
          onChange={(next) => setCategoryId(next as number)}
          options={categories}
          placeholder='请选择分类'
        />
        {!hasCategories && <p className='text-xs text-destructive'>请先创建分类</p>}
      </Field>

      {tree && (
        <div className='space-y-1.5'>
          <div className='flex items-center justify-between gap-2'>
            <span className='text-sm font-medium'>选择链接</span>
            <div className='flex items-center gap-2 text-xs text-muted-foreground'>
              <span>
                已选 {selectedIds.size} / {allLinks.length}
              </span>
              <button
                type='button'
                disabled={allSelected}
                onClick={() => setSelectedIds(new Set(allLinks.map((link) => link.id)))}
                className='underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-40'
              >
                全选
              </button>
              <button
                type='button'
                disabled={selectedIds.size === 0}
                onClick={() => setSelectedIds(new Set())}
                className='underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-40'
              >
                清空
              </button>
            </div>
          </div>
          <div className='max-h-72 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-1.5 dark:border-zinc-800 dark:bg-zinc-900/40'>
            <BookmarkTreeRows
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
      )}

      <DialogFooter className='pt-2'>
        <Button type='button' variant='outline' onClick={onClose}>
          取消
        </Button>
        <Button
          type='submit'
          disabled={!tree || selectedIds.size === 0 || !categoryId || !hasCategories || importing || parsing}
        >
          {importing ? '导入中...' : selectedIds.size > 0 ? `导入 ${selectedIds.size} 条` : '导入'}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function BookmarkImportDialog({
  open,
  onOpenChange,
  ...props
}: BookmarkImportDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle>导入书签</DialogTitle>
        </DialogHeader>
        <BookmarkImportForm {...props} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}
