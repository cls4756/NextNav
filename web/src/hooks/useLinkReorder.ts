import { useRef, useState, type PointerEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { api, type GroupDTO, type LinkDTO } from '@/lib/api'
import { categoryLinks, reorderGroupLinks } from '@/lib/link-order'
import { notifyError } from '@/lib/toast'

export function useLinkReorder(groups: GroupDTO[], enabled: boolean, onSaved: () => Promise<void>) {
  const [optimistic, setOptimistic] = useState<{ source: GroupDTO[]; groups: GroupDTO[] } | null>(null)
  const [activeId, setActiveId] = useState<number | null>(null)
  const [targetId, setTargetId] = useState<number | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const drag = useRef<{ link: LinkDTO; targetId: number | null; pointerId: number } | null>(null)
  const saving = useRef(false)
  const currentGroups = enabled && optimistic?.source === groups ? optimistic.groups : groups

  const cancel = () => {
    drag.current = null
    setActiveId(null)
    setTargetId(null)
  }

  const save = async (sourceId: number, destinationId: number) => {
    if (!enabled || saving.current) return
    const next = reorderGroupLinks(currentGroups, sourceId, destinationId)
    if (!next) return
    saving.current = true
    setIsSaving(true)
    setOptimistic({ source: groups, groups: next.groups })
    let persisted = false
    try {
      await api.reorderLinks(next.categoryId, next.ids)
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
    const valid = categoryLinks(currentGroups, current.link.categoryId).some((link) => link.id === id)
    current.targetId = valid && id !== current.link.id ? id : null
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
        setActiveId(link.id)
      },
      onPointerMove: move,
      onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
        if (drag.current?.pointerId !== event.pointerId) return
        move(event)
        const destinationId = drag.current?.targetId
        cancel()
        if (destinationId) void save(link.id, destinationId)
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
        if (destination) void save(link.id, destination.id)
      },
    } : undefined,
  })

  return { groups: currentGroups, getCardProps }
}
