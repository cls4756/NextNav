import { useState, useEffect, useMemo, useRef } from 'react'
import { api } from '@/lib/api'
import { notifyError, notifySuccess } from '@/lib/toast'
import { useSettings } from '@/lib/query'
import { cn, formatFaviconUrl } from '@/lib/utils'
import { flattenCategoryTree, type CategoryTreeNode } from '@/lib/category-tree'
import {
  BUILTIN_FAVICON_PRESETS,
  hasFaviconPreset,
  loadFaviconPresets,
  type FaviconPreset,
} from '@/lib/favicon-presets'
import { Sparkles, Upload, Trash2, Globe, ChevronDown, Image as ImageIcon, Images } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Field, FieldHint } from '@/components/Field'
import { SiteIcon } from '@/components/SiteIcon'
import { CategoryTreeSelect } from '@/components/CategoryTreeSelect'
import { IconLibraryPicker } from '@/components/IconLibraryPicker'

// 图标预览的输入停顿阈值，避免逐字符触发内置 favicon 代理回源。
const PREVIEW_FAVICON_DELAY_MS = 1000

export interface LinkDialogData {
  id?: number
  categoryId: number
  title: string
  url: string
  backupUrl?: string | null
  description?: string | null
  iconPath?: string | null
  customIconUrl?: string | null
  sort?: number
  isPrivate?: boolean
  openInNewTab?: boolean | null
  skipCheck?: boolean
}

// 链接打开方式：inherit 跟随站点全局设置，blank 新标签页，self 当前标签页。
type OpenMode = 'inherit' | 'blank' | 'self'

interface LinkDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  link?: LinkDialogData | null
  defaultCategoryId?: number
  categories: CategoryTreeNode[]
  faviconServiceUrl?: string | null
  onSuccess: () => void
}

interface LinkFormProps {
  link?: LinkDialogData | null
  defaultCategoryId?: number
  categories: CategoryTreeNode[]
  faviconServiceUrl?: string | null
  onSuccess: () => void
  onClose: () => void
}

export function LinkForm({
  link,
  defaultCategoryId,
  categories,
  faviconServiceUrl,
  onSuccess,
  onClose,
}: LinkFormProps) {
  const { data: settings } = useSettings(faviconServiceUrl === undefined)
  const isEdit = Boolean(link?.id)
  const flatCategories = useMemo(() => flattenCategoryTree(categories), [categories])

  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [categoryId, setCategoryId] = useState<number>(0)
  const [description, setDescription] = useState('')
  const [backupUrl, setBackupUrl] = useState('')
  const [iconPath, setIconPath] = useState('')
  const [iconLink, setIconLink] = useState('')
  const [previewTargetUrl, setPreviewTargetUrl] = useState('')
  const [sortWeight, setSortWeight] = useState('10')
  const [isPrivate, setIsPrivate] = useState(false)
  const [skipCheck, setSkipCheck] = useState(false)
  const [openMode, setOpenMode] = useState<OpenMode>('inherit')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isFetchingMeta, setIsFetchingMeta] = useState(false)
  const [uploadingIcon, setUploadingIcon] = useState(false)
  const [iconPickerOpen, setIconPickerOpen] = useState(false)
  const iconInputRef = useRef<HTMLInputElement>(null)
  const iconSelectionVersion = useRef(0)

  // Uploads need an existing link, so new links stage the file until save.
  const [pendingIconFile, setPendingIconFile] = useState<File | null>(null)
  const [stagedBlobUrl, setStagedBlobUrl] = useState<string | null>(null)

  async function handleIconFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    iconSelectionVersion.current += 1
    const selectionVersion = iconSelectionVersion.current
    setIconLink('')

    // 无论新建还是编辑，立即生成本地预览，提供 0 延迟视觉反馈
    if (stagedBlobUrl) {
      URL.revokeObjectURL(stagedBlobUrl)
    }
    const blobUrl = URL.createObjectURL(file)
    setStagedBlobUrl(blobUrl)

    if (!isEdit || !link?.id) {
      setPendingIconFile(file)
      return
    }
    setUploadingIcon(true)
    try {
      const updated = await api.uploadLinkIcon(link.id, file)
      if (selectionVersion === iconSelectionVersion.current) setIconPath(updated.iconPath || '')
    } catch (err: unknown) {
      notifyError(err, '图标上传失败')
    } finally {
      setUploadingIcon(false)
    }
  }

  async function clearUploadedIcon() {
    iconSelectionVersion.current += 1
    if (stagedBlobUrl) {
      URL.revokeObjectURL(stagedBlobUrl)
    }
    setPendingIconFile(null)
    setStagedBlobUrl(null)
    setIconPath('')
    if (!isEdit || !link?.id) {
      return
    }
    setUploadingIcon(true)
    try {
      await api.clearLinkIcon(link.id)
    } catch (err: unknown) {
      notifyError(err, '删除图标失败')
    } finally {
      setUploadingIcon(false)
    }
  }

  // 复用图标库中已上传的文件：直接写入图标路径，保存时由服务端校验引用。
  function applyLibraryIcon(path: string) {
    iconSelectionVersion.current += 1
    if (stagedBlobUrl) {
      URL.revokeObjectURL(stagedBlobUrl)
    }
    setPendingIconFile(null)
    setStagedBlobUrl(null)
    setIconPath(path)
    setIconLink('')
    setIconPickerOpen(false)
  }

  function applyIconLink(value: string) {
    iconSelectionVersion.current += 1
    setIconLink(value)
    if (!value.trim()) return
    if (stagedBlobUrl) URL.revokeObjectURL(stagedBlobUrl)
    setPendingIconFile(null)
    setStagedBlobUrl(null)
    setIconPath('')
  }

  const effectiveFaviconServiceUrl = faviconServiceUrl ?? settings?.site.faviconServiceUrl

  // 预设可能在设置页中增删，每次打开对话框重新读取。
  const [customPresets, setCustomPresets] = useState<FaviconPreset[]>(() => loadFaviconPresets())

  const faviconPresets = useMemo<FaviconPreset[]>(() => {
    const globalUrl = effectiveFaviconServiceUrl?.trim() ?? ''
    const list = [...BUILTIN_FAVICON_PRESETS, ...customPresets]
    const isKnownPreset = globalUrl !== '' && hasFaviconPreset(list, globalUrl)
    return isKnownPreset || !globalUrl ? list : [{ name: '全局设置', url: globalUrl }, ...list]
  }, [effectiveFaviconServiceUrl, customPresets])

  const activeFaviconPresetUrl =
    faviconPresets.find((preset) => formatFaviconUrl(preset.url, url) === iconLink.trim())?.url ?? ''

  function applyFaviconPreset(presetUrl: string) {
    const generated = formatFaviconUrl(presetUrl, url)
    if (!generated) {
      notifyError('请先填写有效的网址')
      return
    }
    applyIconLink(generated)
  }

  // 本地图标与图标链接正常预览，站点图标服务兜底淡显。
  const uploadedIconUrl = stagedBlobUrl ?? (iconPath ? `/${iconPath.replace(/^\//, '')}` : null)
  const previewIconUrl =
    uploadedIconUrl || iconLink.trim() || formatFaviconUrl(effectiveFaviconServiceUrl, previewTargetUrl)

  async function handleAutoFetch() {
    const trimmed = url.trim()
    if (!trimmed) return
    const selectionVersion = iconSelectionVersion.current
    setIsFetchingMeta(true)
    try {
      const meta = await api.fetchMeta(trimmed)
      if (meta.title && !title) setTitle(meta.title)
      if (meta.description && !description) setDescription(meta.description)
      if (meta.resolvedUrl && trimmed !== meta.resolvedUrl) setUrl(meta.resolvedUrl)
      if (meta.iconPath && !iconLink.trim() && selectionVersion === iconSelectionVersion.current) {
        setIconPath(meta.iconPath)
      }
    } catch {
      notifyError('元数据抓取失败，请手动填写')
    } finally {
      setIsFetchingMeta(false)
    }
  }

  useEffect(() => {
    setPendingIconFile(null)
    setStagedBlobUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return null
    })
    setUploadingIcon(false)
    setIconPickerOpen(false)
    setCustomPresets(loadFaviconPresets())
    if (link) {
      setTitle(link.title || '')
      setUrl(link.url || '')
      setCategoryId(link.categoryId || flatCategories[0]?.id || 0)
      setDescription(link.description || '')
      setBackupUrl(link.backupUrl || '')
      setIconPath(link.iconPath || '')
      setIconLink(link.customIconUrl || '')
      setPreviewTargetUrl(link.url || '')
      setSortWeight(String(link.sort ?? 10))
      setIsPrivate(link.isPrivate ?? false)
      setSkipCheck(link.skipCheck ?? false)
      setOpenMode(link.openInNewTab == null ? 'inherit' : link.openInNewTab ? 'blank' : 'self')
    } else {
      setTitle('')
      setUrl('')
      setCategoryId(defaultCategoryId || flatCategories[0]?.id || 0)
      setDescription('')
      setBackupUrl('')
      setIconPath('')
      setIconLink('')
      setPreviewTargetUrl('')
      setSortWeight('10')
      setIsPrivate(false)
      setSkipCheck(false)
      setOpenMode('inherit')
    }
  }, [link?.id])

  useEffect(() => {
    const timer = window.setTimeout(() => setPreviewTargetUrl(url.trim()), PREVIEW_FAVICON_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [url])

  useEffect(() => {
    return () => {
      if (stagedBlobUrl) {
        URL.revokeObjectURL(stagedBlobUrl)
      }
    }
  }, [stagedBlobUrl])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const targetCatId = categoryId || flatCategories[0]?.id
    if (!targetCatId) {
      notifyError('请先创建或选择分类')
      return
    }

    setIsSubmitting(true)

    const openInNewTab = openMode === 'inherit' ? null : openMode === 'blank'

    try {
      if (isEdit && link?.id) {
        await api.updateLink(link.id, {
          title: title.trim(),
          url: url.trim(),
          categoryId: targetCatId,
          description: description.trim() || null,
          backupUrl: backupUrl.trim() || null,
          iconPath: iconPath || null,
          iconUrl: iconLink.trim() || null,
          sort: sortWeight.trim() !== '' ? Number(sortWeight) : 10,
          isPrivate,
          openInNewTab,
          skipCheck,
        })
      } else {
        const created = await api.createLink({
          title: title.trim(),
          url: url.trim(),
          categoryId: targetCatId,
          description: description.trim() || null,
          backupUrl: backupUrl.trim() || null,
          iconPath: iconPath || null,
          iconUrl: iconLink.trim() || null,
          sort: sortWeight.trim() !== '' ? Number(sortWeight) : 10,
          isPrivate,
          openInNewTab,
          skipCheck,
        })
        if (pendingIconFile) {
          // A staged upload needs the new link id, so attach it after create.
          await api.uploadLinkIcon(created.id, pendingIconFile)
        }
      }
      onSuccess()
      onClose()
      notifySuccess(isEdit ? '链接已更新' : '链接已新建')
    } catch (err: unknown) {
      notifyError(err, '保存链接失败')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <>
      <form onSubmit={handleSubmit} className='space-y-4 pt-1'>
        <Field label='链接名称' htmlFor='link-form-title'>
          <Input
            id='link-form-title'
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder='例如：GitHub'
            required
          />
        </Field>

        <Field label='网址 URL' htmlFor='link-form-url'>
          <div className='flex items-center gap-2'>
            <Input
              id='link-form-url'
              type='url'
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder='https://...'
              required
              className='flex-1'
            />
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={isFetchingMeta || !url.trim()}
              onClick={handleAutoFetch}
              className='shrink-0 gap-1 text-xs'
            >
              <Sparkles className='size-3.5' />
              <span>{isFetchingMeta ? '抓取中...' : '自动获取'}</span>
            </Button>
          </div>
        </Field>

        <Field label='所属分类' htmlFor='link-form-cat'>
          <CategoryTreeSelect
            id='link-form-cat'
            value={categoryId}
            onChange={(next) => setCategoryId(next as number)}
            options={categories}
            placeholder='请选择分类'
          />
        </Field>

        <Field label='描述' htmlFor='link-form-desc'>
          <textarea
            id='link-form-desc'
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder='简短的功能介绍或备注信息'
            rows={2}
            className='flex min-h-16 w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30'
          />
        </Field>

        <Field
          label={
            <>
              图标
              <FieldHint>支持 PNG、JPEG、WebP、GIF、BMP、AVIF、SVG、ICO</FieldHint>
            </>
          }
          htmlFor='link-form-icon-file'
        >
          <div className='flex items-center gap-3'>
            {previewIconUrl ? (
              <div
                className={cn(
                  'flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted/30',
                  !uploadedIconUrl && !iconLink.trim() && 'opacity-50',
                )}
              >
                <SiteIcon name={title || '?'} url={url} iconUrl={previewIconUrl} size={40} />
              </div>
            ) : (
              <div
                aria-hidden='true'
                className='flex size-10 shrink-0 items-center justify-center rounded-full border border-dashed border-border bg-muted/40'
              >
                <ImageIcon className='size-4 text-muted-foreground/50' />
              </div>
            )}
            <div className='flex flex-wrap items-center gap-2'>
              <input
                ref={iconInputRef}
                type='file'
                accept='image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,image/svg+xml,image/x-icon'
                className='hidden'
                id='link-form-icon-file'
                onChange={handleIconFileChange}
              />
              <Button
                type='button'
                variant='outline'
                size='sm'
                disabled={uploadingIcon}
                onClick={() => setIconPickerOpen(true)}
                className='gap-1.5 text-xs'
              >
                <Images className='size-3.5' />
                <span>图标库</span>
              </Button>
              <Button
                type='button'
                variant='outline'
                size='sm'
                disabled={uploadingIcon}
                onClick={() => iconInputRef.current?.click()}
                className='gap-1.5 text-xs'
              >
                <Upload className='size-3.5' />
                <span>{uploadingIcon ? '上传中...' : '上传图标'}</span>
              </Button>
              {iconPath || pendingIconFile ? (
                <Button
                  type='button'
                  variant='destructive'
                  size='sm'
                  disabled={uploadingIcon}
                  onClick={clearUploadedIcon}
                  className='gap-1.5 text-xs'
                >
                  <Trash2 className='size-3.5' />
                  <span>删除图标</span>
                </Button>
              ) : null}
            </div>
          </div>
        </Field>

        <Field label='图标链接' htmlFor='link-form-icon-link'>
          <div className='flex items-center gap-2'>
            <Input
              id='link-form-icon-link'
              value={iconLink}
              onChange={(e) => applyIconLink(e.target.value)}
              placeholder='填写图片链接，预览后保存'
              className='flex-1'
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  disabled={!url.trim()}
                  className='shrink-0 gap-1 text-xs'
                >
                  <Globe className='size-3.5' />
                  <span>Favicon</span>
                  <ChevronDown className='size-3 opacity-60' />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='w-52'>
                <DropdownMenuRadioGroup
                  value={activeFaviconPresetUrl}
                  onValueChange={applyFaviconPreset}
                >
                  {faviconPresets.map((preset) => (
                    <DropdownMenuRadioItem
                      key={preset.url}
                      value={preset.url}
                      title={preset.url}
                      className='text-xs'
                    >
                      {preset.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </Field>

        <div className='grid grid-cols-1 gap-3 sm:grid-cols-[7rem_1fr]'>
          <Field label='排序' htmlFor='link-form-sort'>
            <Input
              id='link-form-sort'
              type='number'
              value={sortWeight}
              onChange={(e) => setSortWeight(e.target.value)}
              placeholder='默认 10'
            />
          </Field>

          <Field label='打开方式' htmlFor='link-form-open-mode'>
            <select
              id='link-form-open-mode'
              value={openMode}
              onChange={(e) => setOpenMode(e.target.value as OpenMode)}
              className='flex h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30'
            >
              <option value='inherit'>跟随全局设置</option>
              <option value='blank'>新标签页</option>
              <option value='self'>当前标签页</option>
            </select>
          </Field>
        </div>

        <Field label='备用网址' htmlFor='link-form-backup'>
          <Input
            id='link-form-backup'
            type='url'
            value={backupUrl}
            onChange={(e) => setBackupUrl(e.target.value)}
            placeholder='可选镜像或内网地址'
          />
        </Field>

        <div className='flex flex-wrap items-center gap-x-5 gap-y-2'>
          <label htmlFor='link-form-private' className='flex cursor-pointer items-center gap-2 text-sm select-none'>
            <input
              type='checkbox'
              id='link-form-private'
              checked={isPrivate}
              onChange={(e) => setIsPrivate(e.target.checked)}
              className='size-4 rounded border-input text-primary focus:ring-ring'
            />
            设为私有
          </label>
          <div className='flex items-center gap-1.5'>
            <label htmlFor='link-form-skip-check' className='flex cursor-pointer items-center gap-2 text-sm select-none'>
              <input
                type='checkbox'
                id='link-form-skip-check'
                checked={skipCheck}
                onChange={(e) => setSkipCheck(e.target.checked)}
                className='size-4 rounded border-input text-primary focus:ring-ring'
              />
              跳过健康检查
            </label>
            <FieldHint>不检测该链接，始终视为正常</FieldHint>
          </div>
        </div>

        <DialogFooter className='pt-2'>
          <Button type='button' variant='outline' onClick={onClose}>
            取消
          </Button>
          <Button type='submit' disabled={isSubmitting}>
            {isSubmitting ? '保存中...' : '保存'}
          </Button>
        </DialogFooter>
      </form>

      <IconLibraryPicker
        open={iconPickerOpen}
        onOpenChange={setIconPickerOpen}
        value={iconPath}
        onSelect={applyLibraryIcon}
      />
    </>
  )
}

export function LinkDialog({ open, onOpenChange, ...props }: LinkDialogProps) {
  const isEdit = Boolean(props.link?.id)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto'>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑链接' : '新建链接'}</DialogTitle>
        </DialogHeader>
        <LinkForm {...props} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}
