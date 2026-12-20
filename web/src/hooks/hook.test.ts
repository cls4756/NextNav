// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCopyFeedback } from './useCopyFeedback'
import { useDebouncedValue } from './useDebouncedValue'
import { useLongPress } from './useLongPress'
import { useLinkReorder } from './useLinkReorder'
import { api, type GroupDTO, type LinkDTO } from '@/lib/api'
import type { KeyboardEvent, MouseEvent, PointerEvent, TouchEvent } from 'react'

describe('useLongPress', () => {
  const pointer = (overrides: Partial<PointerEvent> = {}) => ({
    pointerType: 'touch',
    isPrimary: true,
    clientX: 10,
    clientY: 20,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  }) as unknown as PointerEvent
  const contextMenu = (overrides: Partial<MouseEvent> = {}) => ({
    clientX: 12,
    clientY: 24,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    nativeEvent: {},
    ...overrides,
  }) as unknown as MouseEvent<HTMLElement>

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('触屏长按达到阈值后回调，抬起或卸载会取消计时', () => {
    const onLongPress = vi.fn()
    const { result, unmount } = renderHook(() => useLongPress(onLongPress, 700))

    act(() => result.current.onPointerDown(pointer()))
    act(() => vi.advanceTimersByTime(699))
    expect(onLongPress).not.toHaveBeenCalled()

    act(() => vi.advanceTimersByTime(1))
    expect(onLongPress).toHaveBeenCalledWith({ x: 10, y: 20 })
    expect(result.current.consumeLongPress()).toBe(true)
    expect(result.current.consumeLongPress()).toBe(false)

    act(() => result.current.onPointerDown(pointer({ clientX: 2, clientY: 3 })))
    act(() => result.current.onPointerUp(pointer({ clientX: 2, clientY: 3 })))
    act(() => vi.advanceTimersByTime(700))
    expect(onLongPress).toHaveBeenCalledTimes(1)

    act(() => result.current.onPointerDown(pointer({ clientX: 4, clientY: 5 })))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('移动超过阈值取消当前长按，鼠标按下不进入触摸计时', () => {
    const onLongPress = vi.fn()
    const { result } = renderHook(() => useLongPress(onLongPress, 700, 10))

    act(() => result.current.onPointerDown(pointer()))
    act(() => result.current.onPointerMove(pointer({ clientX: 30, clientY: 20 })))
    act(() => vi.advanceTimersByTime(700))
    expect(onLongPress).not.toHaveBeenCalled()

    act(() => result.current.onPointerDown(pointer({ pointerType: 'mouse' })))
    act(() => vi.advanceTimersByTime(700))
    expect(onLongPress).not.toHaveBeenCalled()
  })

  it('接管原生 contextmenu，触屏来源只处理一次并阻止默认菜单', () => {
    const onLongPress = vi.fn()
    const { result } = renderHook(() => useLongPress(onLongPress))
    const first = contextMenu({
      nativeEvent: { pointerType: 'touch' } as unknown as MouseEvent['nativeEvent'],
    })
    const second = contextMenu()

    act(() => result.current.onPointerDown(pointer()))
    act(() => result.current.onContextMenu(first))
    act(() => result.current.onContextMenu(second))

    expect(first.preventDefault).toHaveBeenCalledOnce()
    expect(first.stopPropagation).toHaveBeenCalledOnce()
    expect(second.preventDefault).toHaveBeenCalledOnce()
    expect(onLongPress).toHaveBeenCalledTimes(1)
    expect(onLongPress).toHaveBeenCalledWith({ x: 12, y: 24 })
    expect(result.current.consumeLongPress()).toBe(true)
  })

  it('pointercancel 后到达的 contextmenu 仍识别为触屏并保留起点坐标', () => {
    const onLongPress = vi.fn()
    const { result } = renderHook(() => useLongPress(onLongPress))
    const event = contextMenu({ clientX: 0, clientY: 0 })

    act(() => result.current.onTouchStart({
      touches: [{ clientX: 40, clientY: 50 }],
    } as unknown as TouchEvent))
    act(() => result.current.onPointerDown(pointer({ clientX: 40, clientY: 50 })))
    act(() => result.current.onPointerCancel(pointer({ clientX: 40, clientY: 50 })))
    act(() => result.current.onContextMenu(event))

    expect(onLongPress).toHaveBeenCalledWith({ x: 40, y: 50 })
    expect(result.current.consumeLongPress()).toBe(true)
  })

  it('触屏结束会取消计时，后续 contextmenu 仍视为触屏来源', () => {
    const onLongPress = vi.fn()
    const { result } = renderHook(() => useLongPress(onLongPress))

    act(() => result.current.onTouchStart({
      touches: [{ clientX: 5, clientY: 6 }],
    } as unknown as TouchEvent))
    act(() => result.current.onTouchEnd())
    act(() => vi.advanceTimersByTime(700))
    expect(onLongPress).not.toHaveBeenCalled()

    const event = contextMenu()
    act(() => result.current.onContextMenu(event))
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(result.current.consumeLongPress()).toBe(true)
  })

  it('桌面右键保留自定义菜单并阻止浏览器原生菜单', () => {
    const onLongPress = vi.fn()
    const { result } = renderHook(() => useLongPress(onLongPress))
    const event = contextMenu({
      nativeEvent: { pointerType: 'mouse' } as unknown as MouseEvent['nativeEvent'],
    })

    act(() => result.current.onPointerDown(pointer({ pointerType: 'mouse' })))
    act(() => result.current.onContextMenu(event))

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(onLongPress).toHaveBeenCalledWith({ x: 12, y: 24 })
    expect(result.current.consumeLongPress()).toBe(false)
  })
})

describe('useLinkReorder', () => {
  const makeLink = (id: number, categoryId = 1): LinkDTO => ({
    id, categoryId, title: `链接 ${id}`, url: `https://example.com/${id}`,
    backupUrl: null, description: null, iconUrl: null, isPrivate: false,
    openInNewTab: null, skipCheck: false, status: 'unknown', sort: 10, lastCheckedAt: null,
  })
  const links = [makeLink(1), makeLink(2), makeLink(3)]
  const groups: GroupDTO[] = [{
    id: 1, name: '分组', iconUrl: null, sort: 10, isPrivate: false, links,
    categories: [{ id: 2, name: '分类', iconUrl: null, sort: 10, isPrivate: false, links: [makeLink(4, 2)] }],
  }]
  const key = (value: string) => ({
    key: value, preventDefault: vi.fn(),
  }) as unknown as KeyboardEvent<HTMLButtonElement>

  const rect = (left: number, top: number, width = 160, height = 64) => ({
    left, top, width, height, right: left + width, bottom: top + height,
    x: left, y: top, toJSON: () => {},
  }) as DOMRect

  const cards = new Map<number, ReturnType<typeof createCard>>()

  function createCard(id: number, width = 160, height = 64) {
    const card = document.createElement('div')
    card.dataset.linkId = String(id)
    const content = document.createElement('div')
    content.dataset.linkContent = ''
    content.animate = vi.fn(() => ({
      cancel: vi.fn(),
      onfinish: null,
    }) as unknown as Animation)
    card.appendChild(content)
    document.body.appendChild(card)
    return { card, content, width, height }
  }

  const setSlotPosition = (id: number, left: number, top: number) => {
    const item = cards.get(id)
    if (!item) return
    item.card.getBoundingClientRect = vi.fn(() => rect(left, top, item.width, item.height))
    item.content.getBoundingClientRect = vi.fn(() => rect(left, top, item.width, item.height))
  }

  const pointerDown = (id: number, x: number, y: number) => {
    const item = cards.get(id)
    if (!item) throw new Error(`card ${id} not found`)
    const event = {
      button: 0, isPrimary: true, pointerId: 1, clientX: x, clientY: y,
      preventDefault: vi.fn(), stopPropagation: vi.fn(),
      currentTarget: {
        closest: () => item.card,
        focus: vi.fn(),
        setPointerCapture: vi.fn(),
      },
    } as unknown as PointerEvent<HTMLButtonElement>
    return event
  }

  const dispatchPointer = (type: 'pointermove' | 'pointerup' | 'pointercancel', x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, {
      clientX: { value: x },
      clientY: { value: y },
      pointerId: { value: 1 },
    })
    window.dispatchEvent(event)
  }

  beforeEach(() => {
    cards.clear()
    document.body.innerHTML = ''
    ;[1, 2, 3, 4].forEach((id) => cards.set(id, createCard(id)))
    setSlotPosition(1, 0, 0)
    setSlotPosition(2, 160, 0)
    setSlotPosition(3, 320, 0)
    setSlotPosition(4, 480, 0)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('访客不提供拖拽入口，退出登录恢复服务端数据', async () => {
    const onSaved = vi.fn(async () => {})
    vi.spyOn(api, 'reorderLinks').mockResolvedValue()
    const { result, rerender } = renderHook(
      ({ enabled }) => useLinkReorder(groups, enabled, onSaved),
      { initialProps: { enabled: false } },
    )
    expect(result.current.getCardProps(links[0]).dragHandleProps).toBeUndefined()
    rerender({ enabled: true })
    await act(async () => result.current.getCardProps(links[0]).dragHandleProps?.onKeyDown(key('ArrowRight')))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([2, 1, 3])
    rerender({ enabled: false })
    expect(result.current.groups).toBe(groups)
  })

  it('键盘调整立即更新顺序，保存期间阻止重复提交', async () => {
    let finish!: () => void
    const request = new Promise<void>((resolve) => { finish = resolve })
    const save = vi.spyOn(api, 'reorderLinks').mockReturnValue(request)
    const onSaved = vi.fn(async () => {})
    const { result } = renderHook(() => useLinkReorder(groups, true, onSaved))
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onKeyDown(key('ArrowRight')))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([2, 1, 3])
    expect(result.current.getCardProps(links[0]).dragHandleProps?.disabled).toBe(true)
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onKeyDown(key('ArrowRight')))
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(1, [2, 1, 3])
    await act(async () => finish())
    expect(onSaved).toHaveBeenCalledOnce()
    expect(result.current.getCardProps(links[0]).dragHandleProps?.disabled).toBe(false)
  })

  it('保存失败回滚顺序，成功后的数据刷新失败不回滚', async () => {
    const save = vi.spyOn(api, 'reorderLinks').mockRejectedValueOnce(new Error('保存失败')).mockResolvedValue()
    const onSaved = vi.fn(async () => { throw new Error('刷新失败') })
    const { result } = renderHook(() => useLinkReorder(groups, true, onSaved))
    await act(async () => result.current.getCardProps(links[0]).dragHandleProps?.onKeyDown(key('ArrowRight')))
    expect(result.current.groups).toBe(groups)
    expect(onSaved).not.toHaveBeenCalled()
    await act(async () => result.current.getCardProps(links[0]).dragHandleProps?.onKeyDown(key('ArrowRight')))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([2, 1, 3])
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('拖拽过程中实时预览顺序，释放时保存最终结果', async () => {
    const save = vi.spyOn(api, 'reorderLinks').mockResolvedValue()
    const { result } = renderHook(() => useLinkReorder(groups, true, async () => {}))
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onPointerDown(pointerDown(1, 10, 10)))
    act(() => dispatchPointer('pointermove', 330, 20))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([2, 3, 1])
    expect(result.current.getCardProps(links[2]).isDropTarget).toBe(true)
    expect(save).not.toHaveBeenCalled()

    await act(async () => dispatchPointer('pointerup', 330, 20))
    expect(save).toHaveBeenCalledWith(1, [2, 3, 1])
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([2, 3, 1])

    setSlotPosition(2, 0, 0)
    setSlotPosition(3, 160, 0)
    setSlotPosition(1, 320, 0)
    act(() => result.current.getCardProps(links[1]).dragHandleProps?.onPointerDown(pointerDown(2, 170, 10)))
    act(() => dispatchPointer('pointermove', 330, 20))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([3, 1, 2])
    act(() => dispatchPointer('pointercancel', 330, 20))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([2, 3, 1])

    act(() => result.current.getCardProps(links[1]).dragHandleProps?.onPointerDown(pointerDown(2, 170, 10)))
    await act(async () => dispatchPointer('pointerup', 630, 20))
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('支持从后向前反向拖拽并连续跨越多个槽位', async () => {
    const save = vi.spyOn(api, 'reorderLinks').mockResolvedValue()
    const { result } = renderHook(() => useLinkReorder(groups, true, async () => {}))

    act(() => result.current.getCardProps(links[2]).dragHandleProps?.onPointerDown(pointerDown(3, 330, 10)))
    act(() => dispatchPointer('pointermove', 170, 20))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([1, 3, 2])
    act(() => dispatchPointer('pointermove', 10, 20))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([3, 1, 2])
    act(() => dispatchPointer('pointermove', 170, 20))
    expect(result.current.groups[0].links.map((link) => link.id)).toEqual([1, 3, 2])

    await act(async () => dispatchPointer('pointerup', 170, 20))
    expect(save).toHaveBeenCalledWith(1, [1, 3, 2])
  })

  it('拖动浮层跟随指针，换位卡片触发过渡动画', async () => {
    const save = vi.spyOn(api, 'reorderLinks').mockResolvedValue()
    const { result } = renderHook(() => useLinkReorder(groups, true, async () => {}))
    const overlay = document.createElement('div')
    result.current.getCardProps(links[0]).attachDragOverlay?.(overlay)
    const movedCard = cards.get(3)!
    const positions = [rect(320, 0), rect(160, 0)]
    movedCard.content.getBoundingClientRect = vi.fn(() => positions.shift() ?? rect(160, 0))

    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onPointerDown(pointerDown(1, 30, 10)))
    act(() => dispatchPointer('pointermove', 350, 30))

    expect(overlay.style.transform).toBe('translate3d(320px, 20px, 0)')
    expect(movedCard.content.animate).toHaveBeenCalledWith(
      [
        { transform: 'translate3d(160px, 0px, 0)' },
        { transform: 'translate3d(0, 0, 0)' },
      ],
      { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
    )

    await act(async () => dispatchPointer('pointerup', 350, 30))
    expect(overlay.style.transform).toBe('')
    expect(save).toHaveBeenCalled()
  })
})

describe('useCopyFeedback', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    vi.useFakeTimers()
    writeText.mockReset()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('复制成功后进入 copied 态并在超时后复原', async () => {
    writeText.mockResolvedValue(undefined)
    const { result } = renderHook(() => useCopyFeedback(1000))

    await act(async () => {
      const ok = await result.current.copy('https://example.com')
      expect(ok).toBe(true)
    })

    expect(writeText).toHaveBeenCalledWith('https://example.com')
    expect(result.current.state).toBe('copied')

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(result.current.state).toBe('idle')
  })

  it('写入失败时进入 failed 态并返回 false', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    const { result } = renderHook(() => useCopyFeedback(1000, 1500))

    await act(async () => {
      const ok = await result.current.copy('text')
      expect(ok).toBe(false)
    })

    expect(result.current.state).toBe('failed')

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(result.current.state).toBe('idle')
  })

  it('卸载时清理计时器，避免对已卸载组件更新状态', async () => {
    writeText.mockResolvedValue(undefined)
    const { result, unmount } = renderHook(() => useCopyFeedback(1000))

    await act(async () => {
      await result.current.copy('text')
    })

    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('连续复制以最后一次结果为准', async () => {
    writeText.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
    const { result } = renderHook(() => useCopyFeedback(1000))

    await act(async () => {
      await result.current.copy('a')
    })
    expect(result.current.state).toBe('copied')

    await act(async () => {
      await result.current.copy('b')
    })
    expect(result.current.state).toBe('failed')

    // 失败态时长为默认 2000ms，需推进到足以复原。
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(result.current.state).toBe('idle')
  })

  it('较早的计时器不会清除较新的反馈', async () => {
    writeText.mockResolvedValue(undefined)
    const { result } = renderHook(() => useCopyFeedback(1000))

    await act(async () => {
      await result.current.copy('a')
    })
    // 距第一次成功还剩 500ms 时发生第二次复制，旧计时器本会先触发。
    act(() => {
      vi.advanceTimersByTime(500)
    })
    await act(async () => {
      await result.current.copy('b')
    })

    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(result.current.state).toBe('copied')

    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(result.current.state).toBe('idle')
  })
})

describe('useDebouncedValue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('延迟期内保持旧值，到期后更新', () => {
    const { result, rerender } = renderHook(
      ({ value }) => useDebouncedValue(value, 150),
      { initialProps: { value: 'a' } },
    )

    expect(result.current).toBe('a')
    rerender({ value: 'ab' })
    expect(result.current).toBe('a')

    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(result.current).toBe('ab')
  })

  it('连续输入只应用最后一次', () => {
    const { result, rerender } = renderHook(
      ({ value }) => useDebouncedValue(value, 150),
      { initialProps: { value: '' } },
    )

    for (const value of ['a', 'ab', 'abc']) {
      rerender({ value })
      act(() => {
        vi.advanceTimersByTime(50)
      })
    }
    expect(result.current).toBe('')

    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(result.current).toBe('abc')
  })

  it('延迟为 0 时立即同步', () => {
    const { result, rerender } = renderHook(
      ({ value }) => useDebouncedValue(value, 0),
      { initialProps: { value: 'a' } },
    )

    rerender({ value: 'b' })
    expect(result.current).toBe('b')
  })
})
