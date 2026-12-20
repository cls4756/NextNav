import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { api, type GroupDTO, type LinkDTO } from '@/lib/api'
import { categoryLinks, reorderGroupLinks } from '@/lib/link-order'
import { notifyError } from '@/lib/toast'

const FLIP_DURATION_MS = 220
const FLIP_EASING = 'cubic-bezier(0.2, 0, 0, 1)'
const MIN_SLOT_OVERLAP = 0.5
const ROW_TOLERANCE_PX = 2

type Rect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>

type DragState = {
  link: LinkDTO
  pointerId: number
  offsetX: number
  offsetY: number
  width: number
  height: number
  targetId: number | null
}

type DragOverlaySize = { width: number; height: number }

type WindowPointerHandlers = {
  move: (event: PointerEvent) => void
  up: (event: PointerEvent) => void
  cancel: (event: PointerEvent) => void
}

function containsPoint(rect: Rect, x: number, y: number) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

function intersectionArea(a: Rect, b: Rect) {
  const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  return width * height
}

function sortSlotRects(rects: Rect[]) {
  rects.sort((a, b) =>
    Math.abs(a.top - b.top) > ROW_TOLERANCE_PX ? a.top - b.top : a.left - b.left,
  )
}

function findSlotIndexAtPoint(x: number, y: number, dragRect: Rect, slots: Rect[]) {
  for (let index = 0; index < slots.length; index += 1) {
    if (containsPoint(slots[index], x, y)) return index
  }

  const dragArea = dragRect.width * dragRect.height
  let bestIndex: number | null = null
  let bestRatio = 0

  slots.forEach((slot, index) => {
    const slotArea = slot.width * slot.height
    const referenceArea = Math.min(dragArea, slotArea)
    if (referenceArea <= 0) return
    const ratio = intersectionArea(dragRect, slot) / referenceArea
    if (ratio > bestRatio) {
      bestRatio = ratio
      bestIndex = index
    }
  })

  return bestRatio >= MIN_SLOT_OVERLAP ? bestIndex : null
}

export function useLinkReorder(groups: GroupDTO[], enabled: boolean, onSaved: () => Promise<void>) {
  const [optimistic, setOptimistic] = useState<{ source: GroupDTO[]; groups: GroupDTO[] } | null>(null)
  const [activeId, setActiveId] = useState<number | null>(null)
  const [targetId, setTargetId] = useState<number | null>(null)
  const [dragPreview, setDragPreview] = useState<GroupDTO[] | null>(null)
  const [dragOverlaySize, setDragOverlaySize] = useState<DragOverlaySize | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const dragPreviewRef = useRef<GroupDTO[] | null>(null)
  const drag = useRef<DragState | null>(null)
  const pointerPositionRef = useRef({ x: 0, y: 0 })
  const overlayNodeRef = useRef<HTMLDivElement | null>(null)
  const slotRectsRef = useRef<Rect[]>([])
  const pendingRectsRef = useRef<Map<number, Rect> | null>(null)
  const animationsRef = useRef<Map<HTMLElement, Animation>>(new Map())
  const windowHandlersRef = useRef<WindowPointerHandlers | null>(null)
  const saving = useRef(false)
  const currentGroups = enabled && optimistic?.source === groups ? optimistic.groups : groups
  const currentGroupsRef = useRef(currentGroups)
  currentGroupsRef.current = currentGroups

  const clearAnimations = useCallback(() => {
    animationsRef.current.forEach((animation) => animation.cancel())
    animationsRef.current.clear()
  }, [])

  const updateDragPreview = useCallback((next: GroupDTO[] | null) => {
    dragPreviewRef.current = next
    setDragPreview(next)
  }, [])

  const detachWindowListeners = useCallback(() => {
    const handlers = windowHandlersRef.current
    if (!handlers) return
    window.removeEventListener('pointermove', handlers.move)
    window.removeEventListener('pointerup', handlers.up)
    window.removeEventListener('pointercancel', handlers.cancel)
    windowHandlersRef.current = null
  }, [])

  const captureSlotRects = useCallback((categoryId: number) => {
    const ids = new Set(categoryLinks(currentGroupsRef.current, categoryId).map((link) => link.id))
    const rects: Rect[] = []
    document.querySelectorAll<HTMLElement>('[data-link-id]').forEach((card) => {
      if (!ids.has(Number(card.dataset.linkId))) return
      const rect = card.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) rects.push(rect)
    })
    sortSlotRects(rects)
    slotRectsRef.current = rects
  }, [])

  const captureCardRects = useCallback(
    (categoryId: number) => {
      const sourceId = drag.current?.link.id
      const ids = new Set(categoryLinks(currentGroupsRef.current, categoryId).map((link) => link.id))
      const rects = new Map<number, Rect>()

      document.querySelectorAll<HTMLElement>('[data-link-id]').forEach((card) => {
        const id = Number(card.dataset.linkId)
        if (!ids.has(id) || id === sourceId) return
        const content = card.querySelector<HTMLElement>('[data-link-content]') ?? card
        rects.set(id, content.getBoundingClientRect())
      })

      // 先读取动画中的当前视觉位置，再取消旧动画，换位后从该位置平滑衔接。
      clearAnimations()
      pendingRectsRef.current = rects
    },
    [clearAnimations],
  )

  const applyOverlayPosition = useCallback(() => {
    const node = overlayNodeRef.current
    const current = drag.current
    if (!node || !current) return
    const { x, y } = pointerPositionRef.current
    node.style.transform = `translate3d(${x - current.offsetX}px, ${y - current.offsetY}px, 0)`
  }, [])

  const attachDragOverlay = useCallback(
    (node: HTMLDivElement | null) => {
      const previous = overlayNodeRef.current
      if (previous && previous !== node) previous.style.transform = ''
      overlayNodeRef.current = node
      if (node) applyOverlayPosition()
    },
    [applyOverlayPosition],
  )

  const finishDrag = useCallback(() => {
    detachWindowListeners()
    const overlay = overlayNodeRef.current
    if (overlay) overlay.style.transform = ''
    overlayNodeRef.current = null
    drag.current = null
    dragPreviewRef.current = null
    slotRectsRef.current = []
    pendingRectsRef.current = null
    setDragPreview(null)
    setDragOverlaySize(null)
    setTargetId(null)
    setActiveId(null)
  }, [detachWindowListeners])

  const cancelDrag = useCallback(() => {
    clearAnimations()
    finishDrag()
  }, [clearAnimations, finishDrag])

  const updateTargetAtPoint = useCallback(
    (x: number, y: number) => {
      const current = drag.current
      if (!current) return
      const left = x - current.offsetX
      const top = y - current.offsetY
      const dragRect: Rect = {
        left,
        top,
        right: left + current.width,
        bottom: top + current.height,
        width: current.width,
        height: current.height,
      }
      const slotIndex = findSlotIndexAtPoint(x, y, dragRect, slotRectsRef.current)
      if (slotIndex === null) return

      const base = dragPreviewRef.current ?? currentGroupsRef.current
      const links = categoryLinks(base, current.link.categoryId)
      const sourceIndex = links.findIndex((link) => link.id === current.link.id)
      if (sourceIndex < 0 || slotIndex === sourceIndex || slotIndex >= links.length) return

      const targetLink = links[slotIndex]
      const next = reorderGroupLinks(base, current.link.id, targetLink.id)
      if (!next) return

      captureCardRects(current.link.categoryId)
      current.targetId = targetLink.id
      updateDragPreview(next.groups)
      setTargetId(targetLink.id)
    },
    [captureCardRects, updateDragPreview],
  )

  const save = async (categoryId: number, nextGroups: GroupDTO[]) => {
    if (!enabled || saving.current) return
    const currentIds = categoryLinks(currentGroups, categoryId).map((link) => link.id)
    const nextIds = categoryLinks(nextGroups, categoryId).map((link) => link.id)
    if (nextIds.length === 0 || nextIds.every((id, index) => id === currentIds[index])) return
    saving.current = true
    setIsSaving(true)
    setOptimistic({ source: groups, groups: nextGroups })
    let persisted = false
    try {
      await api.reorderLinks(categoryId, nextIds)
      persisted = true
      await onSaved()
    } catch (error) {
      if (!persisted) setOptimistic(optimistic)
      notifyError(error, persisted ? '刷新失败，请重试' : '保存顺序失败，请重试')
    } finally {
      saving.current = false
      setIsSaving(false)
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save

  const handlePointerMove = useCallback(
    (event: PointerEvent) => {
      const current = drag.current
      if (!current || event.pointerId !== current.pointerId) return
      pointerPositionRef.current = { x: event.clientX, y: event.clientY }
      applyOverlayPosition()
      updateTargetAtPoint(event.clientX, event.clientY)
    },
    [applyOverlayPosition, updateTargetAtPoint],
  )

  const handlePointerUp = useCallback(
    (event: PointerEvent) => {
      const current = drag.current
      if (!current || event.pointerId !== current.pointerId) return
      pointerPositionRef.current = { x: event.clientX, y: event.clientY }
      updateTargetAtPoint(event.clientX, event.clientY)
      const finalGroups = dragPreviewRef.current ?? currentGroupsRef.current
      const hasTarget = current.targetId !== null
      const categoryId = current.link.categoryId
      finishDrag()
      if (hasTarget) void saveRef.current(categoryId, finalGroups)
    },
    [finishDrag, updateTargetAtPoint],
  )

  const handlePointerCancel = useCallback(
    (event: PointerEvent) => {
      if (drag.current?.pointerId !== event.pointerId) return
      cancelDrag()
    },
    [cancelDrag],
  )

  useLayoutEffect(() => {
    const previousRects = pendingRectsRef.current
    if (!previousRects) return
    pendingRectsRef.current = null

    const active = drag.current
    if (!active) return
    const activeLinkId = active.link.id

    document.querySelectorAll<HTMLElement>('[data-link-id]').forEach((card) => {
      const id = Number(card.dataset.linkId)
      if (id === activeLinkId) return
      const previous = previousRects.get(id)
      if (!previous) return
      const content = card.querySelector<HTMLElement>('[data-link-content]')
      if (!content || typeof content.animate !== 'function') return

      const next = content.getBoundingClientRect()
      const dx = previous.left - next.left
      const dy = previous.top - next.top
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return

      const animation = content.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: FLIP_DURATION_MS, easing: FLIP_EASING },
      )
      animationsRef.current.set(content, animation)
      animation.onfinish = () => {
        if (animationsRef.current.get(content) === animation) {
          animationsRef.current.delete(content)
        }
      }
    })
  }, [dragPreview])

  useEffect(() => {
    return () => {
      detachWindowListeners()
      clearAnimations()
      drag.current = null
    }
  }, [clearAnimations, detachWindowListeners])

  const getCardProps = (link: LinkDTO) => ({
    isDragging: enabled && activeId === link.id,
    isDropTarget: enabled && targetId === link.id,
    dragOverlaySize: enabled && activeId === link.id ? dragOverlaySize : null,
    attachDragOverlay,
    dragHandleProps: enabled ? {
      disabled: isSaving,
      onClick: (event: MouseEvent<HTMLButtonElement>) => event.stopPropagation(),
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || !event.isPrimary || saving.current || drag.current) return
        const card = event.currentTarget.closest<HTMLElement>('[data-link-id]')
        if (!card) return
        const rect = card.getBoundingClientRect()
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.focus()
        event.currentTarget.setPointerCapture(event.pointerId)
        captureSlotRects(link.categoryId)
        drag.current = {
          link,
          targetId: null,
          pointerId: event.pointerId,
          offsetX: event.clientX - rect.left,
          offsetY: event.clientY - rect.top,
          width: Math.max(rect.width, 1),
          height: Math.max(rect.height, 1),
        }
        pointerPositionRef.current = { x: event.clientX, y: event.clientY }
        updateDragPreview(null)
        setTargetId(null)
        setDragOverlaySize({
          width: drag.current.width,
          height: drag.current.height,
        })
        setActiveId(link.id)

        const handlers: WindowPointerHandlers = {
          move: handlePointerMove,
          up: handlePointerUp,
          cancel: handlePointerCancel,
        }
        detachWindowListeners()
        windowHandlersRef.current = handlers
        window.addEventListener('pointermove', handlers.move, { passive: true })
        window.addEventListener('pointerup', handlers.up)
        window.addEventListener('pointercancel', handlers.cancel)
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === 'Escape') {
          cancelDrag()
          return
        }
        if (drag.current || saving.current) return
        const offset = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
          : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 0
        if (!offset) return
        event.preventDefault()
        const links = categoryLinks(currentGroups, link.categoryId)
        const index = links.findIndex((item) => item.id === link.id)
        const destination = links[index + offset]
        if (destination) {
          const next = reorderGroupLinks(currentGroups, link.id, destination.id)
          if (next) void save(next.categoryId, next.groups)
        }
      },
    } : undefined,
  })

  return { groups: dragPreview ?? currentGroups, getCardProps }
}
