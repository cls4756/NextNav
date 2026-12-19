// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCopyFeedback } from './useCopyFeedback'
import { useDebouncedValue } from './useDebouncedValue'
import { useLinkReorder } from './useLinkReorder'
import { api, type GroupDTO, type LinkDTO } from '@/lib/api'
import type { KeyboardEvent, PointerEvent } from 'react'

describe('useLinkReorder', () => {
  const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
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
  const pointer = () => ({
    button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10,
    preventDefault: vi.fn(), stopPropagation: vi.fn(),
    currentTarget: { focus: vi.fn(), setPointerCapture: vi.fn() },
  }) as unknown as PointerEvent<HTMLButtonElement>
  const target = (id: number) => {
    const element = document.createElement('div')
    element.dataset.linkId = String(id)
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => element })
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    if (originalElementFromPoint) Object.defineProperty(document, 'elementFromPoint', originalElementFromPoint)
    else Reflect.deleteProperty(document, 'elementFromPoint')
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

  it('拖拽高亮目标并在释放时保存，取消或跨分类不提交', async () => {
    const save = vi.spyOn(api, 'reorderLinks').mockResolvedValue()
    const { result } = renderHook(() => useLinkReorder(groups, true, async () => {}))
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onPointerDown(pointer()))
    target(3)
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onPointerMove(pointer()))
    expect(result.current.getCardProps(links[2]).isDropTarget).toBe(true)
    await act(async () => result.current.getCardProps(links[0]).dragHandleProps?.onPointerUp(pointer()))
    expect(save).toHaveBeenCalledWith(1, [2, 3, 1])
    expect(result.current.getCardProps(links[0]).isDragging).toBe(false)
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onPointerDown(pointer()))
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onPointerCancel())
    act(() => result.current.getCardProps(links[0]).dragHandleProps?.onPointerDown(pointer()))
    target(4)
    await act(async () => result.current.getCardProps(links[0]).dragHandleProps?.onPointerUp(pointer()))
    expect(save).toHaveBeenCalledTimes(1)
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
