import { useRef, useState, type PointerEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { api, type GroupDTO, type LinkDTO } from '@/lib/api'
import { categoryLinks, reorderGroupLinks } from '@/lib/link-order'
import { notifyError } from '@/lib/toast'

export function useLinkReorder(groups: GroupDTO[], enabled: boolean, onSaved: () => Promise<void>) {
  const [optimistic, setOptimistic] = useState<{ source: GroupDTO[]; groups: GroupDTO[] } | null>(null)
  const [activeId, setActiveId] = useState<number | null>(null)
  const [targetId, setTargetId] = useState<number | null>(null)
  const [dragPreview, setDragPreview] = useState<GroupDTO[] | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const dragPreviewRef = useRef<GroupDTO[] | null>(null)
  const drag = useRef<{ link: LinkDTO; targetId: number | null; pointerId: number } | null>(null)
  const saving = useRef(false)
  const currentGroups = enabled && optimistic?.source === groups ? optimistic.groups : groups

  const updateDragPreview = (next: GroupDTO[] | null) => {
    dragPreviewRef.current = next
    setDragPreview(next)
  }

  const cancel = () => {
    drag.current = null
    updateDragPreview(null)
    setActiveId(null)
    setTargetId(null)
  }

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

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-link-id]')
    const id = Number(element?.dataset.linkId)
    // 预览换位后源卡片会落在指针下方，保持当前预览避免目标反复切换。
    if (id === current.link.id) return
    if (id === current.targetId) return

    const valid = categoryLinks(currentGroups, current.link.categoryId).some((link) => link.id === id)
    if (!valid) {
      current.targetId = null
      updateDragPreview(null)
      setTargetId(null)
      return
    }

    // 基于当前预览顺序连续换位，指针回到已换位卡片时可直接还原顺序。
    const base = dragPreviewRef.current ?? currentGroups
    const next = reorderGroupLinks(base, current.link.id, id)
    if (!next) return
    current.targetId = id
    updateDragPreview(next.groups)
    setTargetId(current.targetId)
  }

  const getCardProps = (link: LinkDTO) => ({
    isDragging: enabled && activeId === link.id,
    isDropTarget: enabled && targetId === link.id,
    dragHandleProps: enabled ? {
      disabled: isSaving,
      onClick: (event: MouseEvent<HTMLButtonElement>) => event.stopPropagation(),
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || !event.isPrimary || saving.current) return
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.focus()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { link, targetId: null, pointerId: event.pointerId }
        updateDragPreview(null)
        setTargetId(null)
        setActiveId(link.id)
      },
      onPointerMove: move,
      onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
        if (drag.current?.pointerId !== event.pointerId) return
        move(event)
        const finalGroups = dragPreviewRef.current ?? currentGroups
        const hasTarget = drag.current?.targetId != null
        cancel()
        if (hasTarget) void save(link.categoryId, finalGroups)
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === 'Escape') {
          cancel()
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
