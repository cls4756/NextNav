import { useState, useEffect, useRef, useCallback, type ButtonHTMLAttributes } from 'react'
import type { LinkDTO } from '@/lib/api'
import { useLongPress } from '@/hooks/useLongPress'
import { useCopyFeedback } from '@/hooks/useCopyFeedback'
import { SiteIcon } from '@/components/SiteIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ExternalLink, Copy, QrCode, Edit2, Trash2, Check, Lock, GripVertical } from 'lucide-react'

function linkHost(url: string) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function StatusDot({ status }: { status: LinkDTO['status'] }) {
  if (status === 'dead') {
    return <span className='absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-white bg-red-500 dark:border-[#181a1f]' title='链接失效' />
  }
  return null
}

// 卡片形态：card 为横向信息卡片，tile 为移动端图标磁贴。
const CARD_LINK_CLASS =
  'group relative flex items-center gap-3 rounded-2xl border border-transparent bg-white p-3.5 shadow-[0_1px_3px_rgba(0,0,0,0.05),0_1px_2px_rgba(0,0,0,0.03)] transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md hover:border-black/[0.04] dark:border-transparent dark:bg-[#181a1f] dark:hover:bg-[#20232a] dark:hover:border-white/[0.06] select-none'
const TILE_LINK_CLASS =
  'group relative flex flex-col items-center gap-1 rounded-xl px-0.5 py-1 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06] select-none'

// 磁贴图标随列数收窄，保证密集列下仍有间距。
const TILE_ICON_SIZE: Record<number, number> = { 4: 48, 5: 40 }
const DEFAULT_TILE_COLUMNS = 5

interface LinkCardProps {
  link: LinkDTO
  newTab: boolean
  isAdmin?: boolean
  variant?: 'card' | 'tile'
  tileColumns?: number
  onShowQR: (url: string, title: string) => void
  onEdit?: (link: LinkDTO) => void
  onDelete?: (link: LinkDTO) => void
  dragHandleProps?: ButtonHTMLAttributes<HTMLButtonElement>
  isDragging?: boolean
  isDropTarget?: boolean
  dragOverlaySize?: { width: number; height: number } | null
  attachDragOverlay?: (node: HTMLDivElement | null) => void
}

export function LinkCard({
  link,
  newTab,
  isAdmin,
  variant = 'card',
  tileColumns,
  onShowQR,
  onEdit,
  onDelete,
  dragHandleProps,
  isDragging,
  isDropTarget,
  dragOverlaySize,
  attachDragOverlay,
}: LinkCardProps) {
  const isTile = variant === 'tile'
  const tileIconSize = TILE_ICON_SIZE[tileColumns ?? DEFAULT_TILE_COLUMNS] ?? TILE_ICON_SIZE[DEFAULT_TILE_COLUMNS]
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const descriptionRef = useRef<HTMLParagraphElement>(null)
  const [descriptionTruncated, setDescriptionTruncated] = useState(false)
  const backupCopy = useCopyFeedback()

  useEffect(() => {
    const element = descriptionRef.current
    if (!element) return
    const check = () => setDescriptionTruncated(element.scrollWidth > element.clientWidth)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(element)
    return () => observer.disconnect()
  }, [link.description])

  // 链接级设置优先，未设置时跟随站点全局配置。
  const openInNewTab = link.openInNewTab ?? newTab

  const openURL = (url: string) => {
    window.open(url, openInNewTab ? '_blank' : '_self', openInNewTab ? 'noopener,noreferrer' : undefined)
    setMenuPos(null)
  }

  const openMenuAt = useCallback((x: number, y: number) => {
    setMenuPos({
      x: Math.min(x, window.innerWidth - 180),
      y: Math.min(y, window.innerHeight - 220),
    })
  }, [])

  const { consumeLongPress, onContextMenu, ...longPressHandlers } = useLongPress(({ x, y }) =>
    openMenuAt(x, y)
  )

  useEffect(() => {
    if (!menuPos) return
    const handleClickOutside = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuPos(null)
      }
    }
    const handleScroll = () => setMenuPos(null)
    window.addEventListener('pointerdown', handleClickOutside)
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      window.removeEventListener('pointerdown', handleClickOutside)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [menuPos])

  return (
    <div
      data-link-id={link.id}
      style={isDragging && dragOverlaySize ? dragOverlaySize : undefined}
      className={`group/link relative min-w-0 rounded-2xl transition-[box-shadow,background-color] duration-150 ease-out ${
        isDragging
          ? 'bg-primary/[0.04] ring-1 ring-inset ring-primary/25'
          : isDropTarget
            ? 'bg-primary/[0.06] ring-2 ring-primary/45 dark:bg-primary/[0.08]'
            : ''
      }`}
    >
      <div
        ref={isDragging ? attachDragOverlay : undefined}
        style={isDragging && dragOverlaySize ? dragOverlaySize : undefined}
        className={
          isDragging
            ? 'fixed left-0 top-0 z-[100] cursor-grabbing pointer-events-none will-change-transform'
            : 'relative h-full w-full'
        }
      >
        <Tooltip delayDuration={400}>
          <TooltipTrigger asChild>
            <div
              data-link-content
              className={`h-full w-full ${
                isDragging ? 'scale-[1.03] transition-transform duration-150 ease-out' : ''
              }`}
            >
              <a
                draggable={false}
                href={link.url}
                target={openInNewTab ? '_blank' : undefined}
                rel={openInNewTab ? 'noopener noreferrer' : undefined}
                onContextMenuCapture={onContextMenu}
                onClick={(e) => {
                  if (consumeLongPress()) e.preventDefault()
                }}
                {...longPressHandlers}
                className={`${isTile ? TILE_LINK_CLASS : CARD_LINK_CLASS} long-press-target h-full [&>*]:pointer-events-none ${
                  isDragging
                    ? 'shadow-[0_22px_48px_rgba(0,0,0,0.22)] ring-2 ring-primary/60 dark:shadow-[0_22px_48px_rgba(0,0,0,0.55)]'
                    : ''
                }`}
              >
              <div
                className={
                  isTile
                    ? 'relative flex shrink-0 items-center justify-center rounded-2xl bg-white p-1.5 shadow-[0_1px_3px_rgba(0,0,0,0.06),0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.04] dark:bg-zinc-800 dark:shadow-none dark:ring-white/[0.08]'
                    : 'relative flex size-10 shrink-0 items-center justify-center'
                }
                style={isTile ? { width: tileIconSize + 12, height: tileIconSize + 12 } : undefined}
              >
                <SiteIcon
                  name={link.title}
                  url={link.url}
                  iconUrl={link.iconUrl}
                  size={isTile ? tileIconSize : 40}
                  shape={isTile ? 'squircle' : 'circle'}
                />
                <StatusDot status={link.status} />
              </div>

              {isTile ? (
                <span className='w-full truncate text-center text-xs font-medium leading-4 text-zinc-600 dark:text-zinc-300'>
                  {link.title}
                </span>
              ) : (
                <div className='min-w-0 flex-1 pr-1'>
                  <div className='flex items-center gap-1.5'>
                    <span className='truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100'>
                      {link.title}
                    </span>
                    {link.isPrivate ? (
                      <span title='私有链接'>
                        <Lock className='size-3 shrink-0 text-zinc-400' />
                      </span>
                    ) : null}
                  </div>
                  {link.description ? (
                    <p
                      ref={descriptionRef}
                      className='truncate text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-normal'
                    >
                      {link.description}
                    </p>
                  ) : null}
                </div>
              )}
              </a>
            </div>
          </TooltipTrigger>
          <TooltipContent side='top' sideOffset={8} className='max-w-[260px] space-y-1 break-words text-left'>
            <span className='block font-medium'>{linkHost(link.url)}</span>
            {descriptionTruncated && link.description ? (
              <span className='block text-primary-foreground/70'>{link.description}</span>
            ) : null}
          </TooltipContent>
        </Tooltip>

        {isAdmin && dragHandleProps && (
          <button
            {...dragHandleProps}
            type='button'
            aria-label={`调整 ${link.title} 的顺序`}
            title='拖拽排序，方向键微调'
            style={{ touchAction: 'none' }}
            className='absolute right-0 top-0 z-10 flex size-7 cursor-grab items-center justify-center rounded-lg bg-white/90 text-zinc-400 opacity-100 transition-opacity hover:text-zinc-700 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary active:cursor-grabbing disabled:cursor-wait disabled:opacity-30 md:opacity-0 md:group-hover/link:opacity-100 dark:bg-zinc-900/90 dark:hover:text-zinc-200'
          >
            <GripVertical className='size-4' />
          </button>
        )}
      </div>

      {menuPos && (
        <div
          ref={menuRef}
          className='fixed z-50 min-w-40 rounded-xl border border-zinc-200 bg-white/95 p-1.5 shadow-xl backdrop-blur-md dark:border-zinc-800 dark:bg-[#1a1d24]/95 text-xs text-zinc-700 dark:text-zinc-200 animate-in fade-in zoom-in-95 duration-100'
          style={{ left: menuPos.x, top: menuPos.y }}
        >
          {link.backupUrl ? (
            <button
              type='button'
              onClick={() => openURL(link.backupUrl!)}
              className='flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-800'
            >
              <ExternalLink className='size-3.5 text-zinc-400' />
              <span>打开备用链接</span>
            </button>
          ) : null}

          {link.backupUrl ? (
            <button
              type='button'
              onClick={async () => {
                if (await backupCopy.copy(link.backupUrl!)) {
                  window.setTimeout(() => setMenuPos(null), 1000)
                }
              }}
              className='flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-800'
            >
              {backupCopy.state === 'copied' ? (
                <Check className='size-3.5 text-green-500' />
              ) : backupCopy.state === 'failed' ? (
                <Copy className='size-3.5 text-red-500' />
              ) : (
                <Copy className='size-3.5 text-zinc-400' />
              )}
              <span>
                {backupCopy.state === 'copied'
                  ? '已复制备用链接'
                  : backupCopy.state === 'failed'
                    ? '复制失败，请重试'
                    : '复制备用链接'}
              </span>
            </button>
          ) : null}

          <button
            type='button'
            onClick={() => {
              setMenuPos(null)
              onShowQR(link.url, link.title)
            }}
            className='flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-800'
          >
            <QrCode className='size-3.5 text-zinc-400' />
            <span>二维码</span>
          </button>

          {isAdmin ? (
            <>
              <div className='my-1 border-t border-zinc-100 dark:border-zinc-800' />
              {onEdit ? (
                <button
                  type='button'
                  onClick={() => {
                    setMenuPos(null)
                    onEdit(link)
                  }}
                  className='flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-800'
                >
                  <Edit2 className='size-3.5 text-zinc-400' />
                  <span>编辑链接</span>
                </button>
              ) : null}
              {onDelete ? (
                <button
                  type='button'
                  onClick={() => {
                    setMenuPos(null)
                    onDelete(link)
                  }}
                  className='flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30'
                >
                  <Trash2 className='size-3.5' />
                  <span>删除链接</span>
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}
