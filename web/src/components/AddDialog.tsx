import { useEffect, useState } from 'react'
import type { CategoryTreeNode } from '@/lib/category-tree'
import { cn } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { LinkForm } from '@/components/LinkDialog'
import { BookmarkImportForm } from '@/components/BookmarkImportDialog'
import { CategoryForm } from '@/components/admin/CategoryDialog'

type AddTab = 'link' | 'import' | 'category'

interface AddDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  categories: CategoryTreeNode[]
  rootGroups: { id: number; name: string }[]
  faviconServiceUrl?: string | null
  onSuccess: () => void
}

const TABS: { value: AddTab; label: string }[] = [
  { value: 'link', label: '链接' },
  { value: 'import', label: '导入' },
  { value: 'category', label: '分类' },
]

// 统一的新建入口：默认停在链接页签，可切换到书签导入或分类。
export function AddDialog({
  open,
  onOpenChange,
  categories,
  rootGroups,
  faviconServiceUrl,
  onSuccess,
}: AddDialogProps) {
  const [tab, setTab] = useState<AddTab>('link')

  useEffect(() => {
    if (open) setTab('link')
  }, [open])

  const close = () => onOpenChange(false)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'max-h-[calc(100dvh-2rem)] overflow-y-auto',
          tab === 'import' ? 'sm:max-w-2xl' : 'sm:max-w-lg',
        )}
      >
        <DialogHeader>
          <DialogTitle>新建</DialogTitle>
        </DialogHeader>

        <div
          role='tablist'
          aria-label='新建类型'
          className='flex gap-0.5 rounded-lg bg-zinc-100 p-0.5 dark:bg-zinc-800'
        >
          {TABS.map((item) => (
            <button
              key={item.value}
              type='button'
              role='tab'
              aria-selected={tab === item.value}
              onClick={() => setTab(item.value)}
              className={cn(
                'flex-1 rounded-md py-1.5 text-xs font-medium transition-colors',
                tab === item.value
                  ? 'bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div role='tabpanel' className={tab === 'link' ? '' : 'hidden'}>
          <LinkForm
            categories={categories}
            faviconServiceUrl={faviconServiceUrl}
            onSuccess={onSuccess}
            onClose={close}
          />
        </div>

        <div role='tabpanel' className={tab === 'import' ? '' : 'hidden'}>
          <BookmarkImportForm
            categories={categories}
            onSuccess={onSuccess}
            onClose={close}
          />
        </div>

        <div role='tabpanel' className={tab === 'category' ? '' : 'hidden'}>
          <CategoryForm rootGroups={rootGroups} onSuccess={onSuccess} onClose={close} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
