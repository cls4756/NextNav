import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
  type TouchEvent,
} from 'react'

type LongPressPoint = { x: number; y: number }

// iOS 长按可能先触发 pointercancel，再派发 contextmenu，保留短时间内的触屏来源。
const TOUCH_CONTEXT_MENU_WINDOW_MS = 800

// 触摸/触控笔长按或右键时回调，移动超过阈值或抬起即取消。
export function useLongPress(
  onLongPress: (point: LongPressPoint) => void,
  delay = 700,
  moveThreshold = 10
) {
  const timerRef = useRef<number | null>(null)
  const startRef = useRef<LongPressPoint>({ x: 0, y: 0 })
  const firedRef = useRef(false)
  const touchActiveRef = useRef(false)
  const lastTouchAtRef = useRef(0)

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => clear, [clear])

  const onPointerDown = useCallback(
    (event: PointerEvent) => {
      if (event.pointerType === 'mouse') {
        touchActiveRef.current = false
        lastTouchAtRef.current = 0
        firedRef.current = false
        clear()
        return
      }
      if (!event.isPrimary) return
      clear()
      firedRef.current = false
      touchActiveRef.current = true
      lastTouchAtRef.current = Date.now()
      startRef.current = { x: event.clientX, y: event.clientY }
      const { clientX: x, clientY: y } = event
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        firedRef.current = true
        onLongPress({ x, y })
      }, delay)
    },
    [clear, delay, onLongPress]
  )

  const onPointerMove = useCallback(
    (event: PointerEvent) => {
      if (
        Math.abs(event.clientX - startRef.current.x) > moveThreshold ||
        Math.abs(event.clientY - startRef.current.y) > moveThreshold
      ) {
        clear()
      }
    },
    [clear, moveThreshold]
  )

  const onTouchStart = useCallback((event: TouchEvent) => {
    const touch = event.touches[0]
    if (touch) {
      startRef.current = { x: touch.clientX, y: touch.clientY }
    }
    firedRef.current = false
    touchActiveRef.current = true
    lastTouchAtRef.current = Date.now()
  }, [])

  const onTouchEnd = useCallback(() => {
    touchActiveRef.current = false
    lastTouchAtRef.current = Date.now()
    clear()
  }, [clear])

  const onPointerEnd = useCallback(
    (event: PointerEvent) => {
      touchActiveRef.current = false
      if (event.pointerType !== 'mouse') {
        lastTouchAtRef.current = Date.now()
      }
      clear()
    },
    [clear]
  )

  // 移动端浏览器的原生菜单通常早于长按计时器触发，需在捕获阶段直接接管。
  const onContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      clear()
      if (firedRef.current) return

      const nativeEvent = event.nativeEvent as Event & {
        pointerType?: string
        sourceCapabilities?: { firesTouchEvents?: boolean }
      }
      const pointerType = nativeEvent.pointerType
      const recentTouch =
        lastTouchAtRef.current > 0 && Date.now() - lastTouchAtRef.current <= TOUCH_CONTEXT_MENU_WINDOW_MS
      const touchSource =
        pointerType === 'touch' ||
        pointerType === 'pen' ||
        Boolean(nativeEvent.sourceCapabilities?.firesTouchEvents) ||
        (pointerType !== 'mouse' && (touchActiveRef.current || recentTouch))

      if (touchSource) {
        firedRef.current = true
      }

      const point =
        touchSource && event.clientX === 0 && event.clientY === 0
          ? startRef.current
          : { x: event.clientX, y: event.clientY }
      onLongPress(point)
    },
    [clear, onLongPress]
  )

  const consumeLongPress = useCallback(() => {
    const fired = firedRef.current
    firedRef.current = false
    return fired
  }, [])

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: onPointerEnd,
    onPointerCancel: onPointerEnd,
    onTouchStart,
    onTouchEnd,
    onTouchCancel: onTouchEnd,
    onContextMenu,
    consumeLongPress,
  }
}
