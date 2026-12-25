import { useEffect, useState } from 'react'

/**
 * 轻量进出场过渡 Hook：
 * - open=true 时先挂载，下一帧切入 'open' 触发进场过渡
 * - open=false 时先切入 'closed' 触发离场过渡，durationMs 后卸载
 * - 尊重 prefers-reduced-motion: reduce
 */
export function useAnimatedPresence(
  open: boolean,
  exitDurationMs = 200,
): { rendered: boolean; state: 'open' | 'closed' } {
  const [rendered, setRendered] = useState(open)
  const [state, setState] = useState<'open' | 'closed'>('closed')

  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (open) {
      setRendered(true)
      if (reducedMotion) {
        setState('open')
        return
      }
      let raf2 = 0
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setState('open')
        })
      })
      return () => {
        window.cancelAnimationFrame(raf1)
        if (raf2) window.cancelAnimationFrame(raf2)
      }
    }

    setState('closed')
    if (reducedMotion) {
      setRendered(false)
      return
    }
    const timer = window.setTimeout(() => {
      setRendered(false)
    }, exitDurationMs)
    return () => {
      window.clearTimeout(timer)
    }
  }, [open, exitDurationMs])

  return { rendered, state }
}
