import { useRef, type ReactNode } from 'react'
import { SquarePen, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'

interface CategoryContextMenuProps {
  children: ReactNode
  className?: string
  onClick?: () => void
  onEdit: () => void
  onDelete: () => void
}

export function CategoryContextMenu({
  children,
  className,
  onClick,
  onEdit,
  onDelete,
}: CategoryContextMenuProps) {
  const suppressClickRef = useRef(false)

  return (
    <ContextMenu
      onOpenChange={(open) => {
        suppressClickRef.current = open
      }}
    >
      <ContextMenuTrigger asChild>
        <div
          className={cn('long-press-target', className)}
          onClick={(event) => {
            // 长按菜单弹出后跳过跟进的点击跳转
            if (suppressClickRef.current) {
              suppressClickRef.current = false
              event.preventDefault()
              return
            }
            onClick?.()
          }}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className='w-36'>
        <ContextMenuItem onClick={onEdit}>
          <SquarePen className='mr-2 size-3.5 text-zinc-500' />
          <span>编辑分类</span>
        </ContextMenuItem>
        <ContextMenuItem variant='destructive' onClick={onDelete}>
          <Trash2 className='mr-2 size-3.5' />
          <span>删除分类</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
