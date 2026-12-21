import { useState, useMemo, useEffect, useRef } from 'react'
import {
  Plus,
  ExternalLink,
  Trash2,
  Edit2,
  Copy,
  Check,
  Search,
  CheckCircle2,
  XCircle,
  Shield,
  RotateCcw,
  FolderInput,
  Activity,
  RefreshCw,
  Upload,
} from 'lucide-react'
import { useAdminCategories, useAdminLinks, useInvalidateNavigationData, useCheckStatus } from '@/lib/query'
import { api, type LinkDTO } from '@/lib/api'
import { notifyError, notifySuccess } from '@/lib/toast'
import { useCopyFeedback } from '@/hooks/useCopyFeedback'
import { buildCategoryTree } from '@/lib/category-tree'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { SiteIcon } from '@/components/SiteIcon'
import { TablePagination } from '@/components/admin/TablePagination'
import { LinkDialog } from '@/components/LinkDialog'
import { BookmarkImportDialog } from '@/components/BookmarkImportDialog'
import { CategoryTreeSelect } from '@/components/CategoryTreeSelect'
import { Checkbox } from '@/components/ui/checkbox'
import { DataTableColumnHeader } from '@/components/admin/DataTableColumnHeader'
import { DataTableFloatingBar } from '@/components/admin/DataTableFloatingBar'

export interface LinkWithMeta extends LinkDTO {
  categoryName: string
}

export function AdminLinksPage() {
  const { data: linkData, isLoading } = useAdminLinks()
  const { data: categoryData } = useAdminCategories()
  const invalidate = useInvalidateNavigationData()

  const [keyword, setKeyword] = useState('')
  const [selectedCatId, setSelectedCatId] = useState<number | 'all'>('all')
  const [selectedStatus, setSelectedStatus] = useState<string>('all')

  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)

  const [sortField, setSortField] = useState<'title' | 'category' | 'sort' | 'status'>('title')
  const [sortAsc, setSortAsc] = useState(true)

  const [copiedId, setCopiedId] = useState<number | null>(null)
  const linkCopy = useCopyFeedback()

  const [modalOpen, setModalOpen] = useState(false)
  const [editingLink, setEditingLink] = useState<LinkWithMeta | null>(null)
  const [importOpen, setImportOpen] = useState(false)

  const [deleteItem, setDeleteItem] = useState<LinkWithMeta | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [batchMoveOpen, setBatchMoveOpen] = useState(false)
  const [batchMoveCatId, setBatchMoveCatId] = useState<number>(0)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [isBatchOperating, setIsBatchOperating] = useState(false)

  const { data: checkStatus, refetch: refetchCheckStatus } = useCheckStatus()
  const [isStartingCheck, setIsStartingCheck] = useState(false)
  const [checkingId, setCheckingId] = useState<number | null>(null)
  const wasRunningRef = useRef(false)

  useEffect(() => {
    if (wasRunningRef.current && !checkStatus?.running) {
      invalidate()
    }
    wasRunningRef.current = !!checkStatus?.running
  }, [checkStatus?.running, invalidate])

  async function handleCheckAll() {
    try {
      setIsStartingCheck(true)
      await api.checkAll()
      await refetchCheckStatus()
    } catch (err: unknown) {
      notifyError(err, '启动检测失败')
    } finally {
      setIsStartingCheck(false)
    }
  }

  async function handleCheckLink(link: LinkWithMeta) {
    try {
      setCheckingId(link.id)
      await api.checkLink(link.id)
      await invalidate()
      notifySuccess(`已检测 ${link.title}`)
    } catch (err: unknown) {
      notifyError(err, '检测链接失败')
    } finally {
      setCheckingId(null)
    }
  }

  const categoryTree = useMemo(
    () => buildCategoryTree(categoryData?.groups ?? []),
    [categoryData],
  )

  const flatLinks = useMemo<LinkWithMeta[]>(
    () => (linkData?.items || []).map((link) => ({
      ...link,
      categoryName: link.categoryName || '',
    })),
    [linkData],
  )

  const filteredLinks = useMemo(() => {
    let list = flatLinks.filter((link) => {
      if (keyword.trim()) {
        const q = keyword.toLowerCase()
        const matchTitle = link.title.toLowerCase().includes(q)
        const matchUrl = link.url.toLowerCase().includes(q)
        const matchDesc = link.description?.toLowerCase().includes(q)
        if (!matchTitle && !matchUrl && !matchDesc) return false
      }
      if (selectedCatId !== 'all' && link.categoryId !== selectedCatId) {
        return false
      }
      if (selectedStatus !== 'all') {
        if (selectedStatus === 'private' && !link.isPrivate) return false
        if (selectedStatus !== 'private' && link.status !== selectedStatus) return false
      }
      return true
    })

    list = [...list].sort((a, b) => {
      let cmp = 0
      if (sortField === 'title') cmp = a.title.localeCompare(b.title, 'zh')
      else if (sortField === 'category') cmp = a.categoryName.localeCompare(b.categoryName, 'zh')
      else if (sortField === 'sort') {
        cmp = (a.sort ?? 0) - (b.sort ?? 0)
        if (cmp === 0) {
          cmp = a.id - b.id
        }
      }
      else if (sortField === 'status') cmp = a.status.localeCompare(b.status)
      return sortAsc ? cmp : -cmp
    })

    return list
  }, [flatLinks, keyword, selectedCatId, selectedStatus, sortField, sortAsc])

  const paginatedLinks = useMemo(() => {
    const start = (page - 1) * pageSize
    return filteredLinks.slice(start, start + pageSize)
  }, [filteredLinks, page, pageSize])

  const currentSelectedCount = useMemo(() => {
    return paginatedLinks.filter((l) => selectedIds.has(l.id)).length
  }, [paginatedLinks, selectedIds])
  const isAllCurrentSelected = paginatedLinks.length > 0 && currentSelectedCount === paginatedLinks.length
  const isSomeCurrentSelected = currentSelectedCount > 0 && !isAllCurrentSelected

  const hasFilter = keyword.trim() !== '' || selectedCatId !== 'all' || selectedStatus !== 'all'

  function resetFilters() {
    setKeyword('')
    setSelectedCatId('all')
    setSelectedStatus('all')
    setPage(1)
  }

  function handleSort(field: 'title' | 'category' | 'sort' | 'status') {
    if (sortField === field) {
      setSortAsc(!sortAsc)
    } else {
      setSortField(field)
      setSortAsc(true)
    }
  }

  function copyUrl(id: number, linkUrl: string) {
    setCopiedId(null)
    void linkCopy.copy(linkUrl).then((ok) => {
      if (ok) setCopiedId(id)
    })
  }

  function openCreate() {
    setEditingLink(null)
    setModalOpen(true)
  }

  function openEdit(link: LinkWithMeta) {
    setEditingLink(link)
    setModalOpen(true)
  }

  async function handleDelete(e: React.FormEvent) {
    e.preventDefault()
    if (!deleteItem) return
    setIsDeleting(true)
    try {
      await api.deleteLink(deleteItem.id)
      invalidate()
      setDeleteItem(null)
      notifySuccess('链接已删除')
    } catch (err: unknown) {
      notifyError(err, '删除链接失败')
    } finally {
      setIsDeleting(false)
    }
  }

  async function handleBatchDelete(e: React.FormEvent) {
    e.preventDefault()
    if (selectedIds.size === 0) return
    setIsBatchOperating(true)
    try {
      const result = await api.batchDeleteLinks(Array.from(selectedIds))
      invalidate()
      setSelectedIds(new Set())
      setBatchDeleteOpen(false)
      notifySuccess(`已删除 ${result.deletedCount} 条链接`)
    } catch (err: unknown) {
      notifyError(err, '批量删除链接失败')
    } finally {
      setIsBatchOperating(false)
    }
  }

  async function handleBatchMove(e: React.FormEvent) {
    e.preventDefault()
    if (selectedIds.size === 0 || !batchMoveCatId) return
    setIsBatchOperating(true)
    try {
      const result = await api.batchMoveLinks(Array.from(selectedIds), batchMoveCatId)
      invalidate()
      setSelectedIds(new Set())
      setBatchMoveOpen(false)
      notifySuccess(`已移动 ${result.movedCount} 条链接`)
    } catch (err: unknown) {
      notifyError(err, '批量移动链接失败')
    } finally {
      setIsBatchOperating(false)
    }
  }

  return (
    <div className='space-y-4'>
      <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
        <h1 className='text-2xl font-bold tracking-tight'>链接管理</h1>
        <div className='flex flex-wrap items-center gap-2'>
          {checkStatus?.running ? (
            <div className='flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-600 dark:text-amber-400'>
              <RefreshCw className='size-3.5 animate-spin' />
              <span>检测中 ({checkStatus.done} / {checkStatus.total})</span>
            </div>
          ) : (
            <Button
              variant='outline'
              size='sm'
              className='gap-1.5'
              onClick={handleCheckAll}
              disabled={isStartingCheck}
            >
              <Activity className='size-4 text-emerald-600 dark:text-emerald-400' />
              <span>{isStartingCheck ? '正在启动...' : '检测全站健康'}</span>
            </Button>
          )}

          <Button
            variant='outline'
            size='sm'
            className='gap-1.5'
            onClick={() => setImportOpen(true)}
          >
            <Upload className='size-4' />
            <span>导入书签</span>
          </Button>

          <Button size='sm' className='gap-1.5' onClick={openCreate}>
            <Plus className='size-4' />
            <span>添加链接</span>
          </Button>
        </div>
      </div>

      <div className='flex flex-col sm:flex-row sm:items-center justify-between gap-2.5'>
        <div className='flex flex-1 flex-wrap items-center gap-2'>
          <div className='relative w-full sm:w-64'>
            <Search className='absolute left-2.5 top-2.5 size-3.5 text-muted-foreground' />
            <Input
              placeholder='搜索链接名称或网址...'
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value)
                setPage(1)
              }}
              className='h-8 pl-8 text-xs'
            />
          </div>

          <CategoryTreeSelect
            value={selectedCatId}
            onChange={(next) => {
              setSelectedCatId(next)
              setPage(1)
            }}
            options={categoryTree}
            allowAll
            placeholder='全部分类'
            size='sm'
            className='w-full sm:w-48'
          />

          <select
            value={selectedStatus}
            onChange={(e) => {
              setSelectedStatus(e.target.value)
              setPage(1)
            }}
            className='h-8 rounded-md border border-input bg-background px-2.5 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
          >
            <option value='all'>全部状态</option>
            <option value='dead'>链接失效</option>
            <option value='ok'>正常响应</option>
            <option value='private'>仅私有链接</option>
          </select>

          {hasFilter && (
            <Button
              variant='ghost'
              size='sm'
              onClick={resetFilters}
              className='h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground'
            >
              <RotateCcw className='size-3' />
              <span>重置筛选</span>
            </Button>
          )}
        </div>
      </div>

      <div className='overflow-hidden rounded-md border bg-card shadow-xs'>
        <Table>
            <TableHeader>
              <TableRow className='hover:bg-transparent'>
                <TableHead className='w-12 text-center'>
                  <div className='flex items-center justify-center'>
                    <Checkbox
                      aria-label='全选当页'
                      checked={
                        isAllCurrentSelected
                          ? true
                          : isSomeCurrentSelected
                            ? 'indeterminate'
                            : false
                      }
                      onCheckedChange={(checked) => {
                        const next = new Set(selectedIds)
                        if (checked) {
                          paginatedLinks.forEach((l) => next.add(l.id))
                        } else {
                          paginatedLinks.forEach((l) => next.delete(l.id))
                        }
                        setSelectedIds(next)
                      }}
                    />
                  </div>
                </TableHead>
                <TableHead className='min-w-[180px]'>
                  <DataTableColumnHeader
                    title='链接名称'
                    isSorted={sortField === 'title' ? (sortAsc ? 'asc' : 'desc') : false}
                    onToggle={() => handleSort('title')}
                  />
                </TableHead>
                <TableHead className='min-w-[200px]'>
                  <DataTableColumnHeader title='网址 (URL)' canSort={false} />
                </TableHead>
                <TableHead className='w-36'>
                  <DataTableColumnHeader
                    title='归属分类'
                    isSorted={sortField === 'category' ? (sortAsc ? 'asc' : 'desc') : false}
                    onToggle={() => handleSort('category')}
                  />
                </TableHead>
                <TableHead className='w-28'>
                  <DataTableColumnHeader
                    title='状态'
                    isSorted={sortField === 'status' ? (sortAsc ? 'asc' : 'desc') : false}
                    onToggle={() => handleSort('status')}
                  />
                </TableHead>
                <TableHead className='w-20 text-center'>
                  <DataTableColumnHeader
                    title='排序'
                    align='center'
                    isSorted={sortField === 'sort' ? (sortAsc ? 'asc' : 'desc') : false}
                    onToggle={() => handleSort('sort')}
                  />
                </TableHead>
                <TableHead className='text-right w-24'>
                  <DataTableColumnHeader title='操作' canSort={false} align='right' />
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={7} className='h-28 text-center text-xs text-muted-foreground'>
                    正在加载链接...
                  </TableCell>
                </TableRow>
              ) : paginatedLinks.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className='h-28 text-center text-xs text-muted-foreground'>
                    {hasFilter ? '未找到符合条件的链接' : '暂无链接，点击右上角添加'}
                  </TableCell>
                </TableRow>
              ) : (
                paginatedLinks.map((link) => (
                  <TableRow key={link.id} className='transition-colors'>
                    <TableCell className='text-center'>
                      <div className='flex items-center justify-center'>
                        <Checkbox
                          aria-label={`选择 ${link.title}`}
                          checked={selectedIds.has(link.id)}
                          onCheckedChange={(checked) => {
                            const next = new Set(selectedIds)
                            if (checked) next.add(link.id)
                            else next.delete(link.id)
                            setSelectedIds(next)
                          }}
                        />
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className='flex items-center gap-2.5 min-w-[200px]'>
                        <SiteIcon name={link.title} url={link.url} iconUrl={link.iconUrl} />
                        <div className='min-w-0'>
                          <div className='flex items-center gap-1.5'>
                            <span className='font-medium text-sm truncate'>{link.title}</span>
                            {link.isPrivate && (
                              <Badge variant='secondary' className='text-[10px] px-1 py-0 gap-0.5 font-normal'>
                                <Shield className='size-2.5' />
                                私有
                              </Badge>
                            )}
                          </div>
                          {link.description && (
                            <p className='text-xs text-muted-foreground truncate max-w-[240px]'>
                              {link.description}
                            </p>
                          )}
                        </div>
                      </div>
                    </TableCell>

                    <TableCell>
                      <div className='flex items-center gap-1.5 max-w-[260px]'>
                        <a
                          href={link.url}
                          target='_blank'
                          rel='noopener noreferrer'
                          className='text-xs text-muted-foreground hover:text-foreground hover:underline truncate inline-flex items-center gap-1'
                        >
                          <span className='truncate'>{link.url}</span>
                          <ExternalLink className='size-3 shrink-0' />
                        </a>
                        <Button
                          variant='ghost'
                          size='icon'
                          className='size-6 text-muted-foreground hover:text-foreground shrink-0'
                          onClick={() => copyUrl(link.id, link.url)}
                          title='复制链接'
                        >
                          {copiedId === link.id && linkCopy.state === 'copied' ? (
                            <Check className='size-3 text-emerald-600' />
                          ) : (
                            <Copy className='size-3' />
                          )}
                        </Button>
                      </div>
                    </TableCell>

                    <TableCell>
                      <span className='text-xs text-muted-foreground'>
                        {link.categoryName}
                      </span>
                    </TableCell>

                    <TableCell>
                      {link.skipCheck ? (
                        <span className='text-xs text-muted-foreground'>跳过检测</span>
                      ) : (
                        <>
                          {link.status === 'ok' && (
                            <span className='inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium'>
                              <CheckCircle2 className='size-3.5' />
                              正常
                            </span>
                          )}
                          {link.status === 'dead' && (
                            <span className='inline-flex items-center gap-1 text-xs text-destructive font-medium'>
                              <XCircle className='size-3.5' />
                              失效
                            </span>
                          )}
                          {link.status === 'unknown' && (
                            <span className='text-xs text-muted-foreground'>未检测</span>
                          )}
                        </>
                      )}
                    </TableCell>

                    <TableCell className='text-center text-xs text-muted-foreground font-mono'>
                      {link.sort}
                    </TableCell>

                    <TableCell className='text-right'>
                      <div className='flex items-center justify-end gap-1'>
                        <Button
                          variant='ghost'
                          size='icon'
                          className='size-7'
                          onClick={() => handleCheckLink(link)}
                          disabled={checkingId === link.id || link.skipCheck}
                          title={link.skipCheck ? '该链接已跳过检测' : '检测链接'}
                        >
                          <RefreshCw className={`size-3.5 ${checkingId === link.id ? 'animate-spin' : ''}`} />
                        </Button>
                        <Button
                          variant='ghost'
                          size='icon'
                          className='size-7'
                          onClick={() => openEdit(link)}
                          title='编辑链接'
                        >
                          <Edit2 className='size-3.5' />
                        </Button>
                        <Button
                          variant='ghost'
                          size='icon'
                          className='size-7 text-destructive hover:text-destructive'
                          onClick={() => setDeleteItem(link)}
                          title='删除链接'
                        >
                          <Trash2 className='size-3.5' />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {filteredLinks.length > 0 && (
          <TablePagination
            page={page}
            pageSize={pageSize}
            total={filteredLinks.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            pageSizeOptions={[10, 20, 50]}
          />
        )}

      <DataTableFloatingBar
        selectedCount={selectedIds.size}
        onClearSelection={() => setSelectedIds(new Set())}
      >
        <Button
          variant='ghost'
          size='sm'
          className='h-7 gap-1.5 text-xs'
          onClick={() => {
            setBatchMoveCatId(categoryTree[0]?.id || 0)
            setBatchMoveOpen(true)
          }}
        >
          <FolderInput className='size-3.5' />
          <span>移动到分类</span>
        </Button>
        <Button
          variant='destructive'
          size='sm'
          className='h-7 gap-1.5 text-xs'
          onClick={() => setBatchDeleteOpen(true)}
        >
          <Trash2 className='size-3.5' />
          <span>批量删除</span>
        </Button>
      </DataTableFloatingBar>

      <LinkDialog
        open={modalOpen}
        onOpenChange={setModalOpen}
        link={editingLink}
        categories={categoryTree}
        onSuccess={invalidate}
      />

      <BookmarkImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        categories={categoryTree}
        onSuccess={invalidate}
      />

      <Dialog open={!!deleteItem} onOpenChange={(open) => !open && setDeleteItem(null)}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle className='text-destructive'>删除链接</DialogTitle>
            <DialogDescription>
              确定要删除链接 <strong className='text-foreground'>{deleteItem?.title}</strong> 吗？
              此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleDelete} className='pt-2'>
            <DialogFooter>
              <Button type='button' variant='outline' onClick={() => setDeleteItem(null)}>
                取消
              </Button>
              <Button type='submit' variant='destructive' disabled={isDeleting}>
                {isDeleting ? '删除中...' : '确认删除'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={batchMoveOpen} onOpenChange={setBatchMoveOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>批量移动分类</DialogTitle>
            <DialogDescription>
              将选中的 {selectedIds.size} 个链接移动至以下分类：
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleBatchMove} className='space-y-4 pt-2'>
            <CategoryTreeSelect
              value={batchMoveCatId}
              onChange={(next) => setBatchMoveCatId(next as number)}
              options={categoryTree}
              size='sm'
            />
            <DialogFooter>
              <Button type='button' variant='outline' onClick={() => setBatchMoveOpen(false)}>
                取消
              </Button>
              <Button type='submit' disabled={isBatchOperating || !batchMoveCatId}>
                {isBatchOperating ? '移动中...' : '确认移动'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={batchDeleteOpen} onOpenChange={setBatchDeleteOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle className='text-destructive'>批量删除链接</DialogTitle>
            <DialogDescription>
              确定要删除选中的 <strong className='text-foreground'>{selectedIds.size}</strong> 个链接吗？此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleBatchDelete} className='pt-2'>
            <DialogFooter>
              <Button type='button' variant='outline' onClick={() => setBatchDeleteOpen(false)}>
                取消
              </Button>
              <Button type='submit' variant='destructive' disabled={isBatchOperating}>
                {isBatchOperating ? '删除中...' : '确认删除'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
