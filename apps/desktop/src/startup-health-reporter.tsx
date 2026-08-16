import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect } from 'react'

import { $desktopBoot } from './store/boot'

interface StartupHealthReporterProps {
  applicationReady?: boolean
  children: ReactNode
  reportHealthy?: () => Promise<unknown> | unknown
  scheduleAfterPaint?: (callback: () => void) => () => void
}

export function scheduleAfterNextPaint(callback: () => void): () => void {
  let secondFrame: number | undefined

  const firstFrame = window.requestAnimationFrame(() => {
    secondFrame = window.requestAnimationFrame(callback)
  })

  return () => {
    window.cancelAnimationFrame(firstFrame)

    if (secondFrame !== undefined) {
      window.cancelAnimationFrame(secondFrame)
    }
  }
}

async function reportStartupHealthy(): Promise<void> {
  const signalStartupHealthy = window.hermesDesktop?.signalStartupHealthy

  if (typeof signalStartupHealthy === 'function') {
    await signalStartupHealthy()
  }
}

export function StartupHealthReporter({
  applicationReady,
  children,
  reportHealthy = reportStartupHealthy,
  scheduleAfterPaint = scheduleAfterNextPaint
}: StartupHealthReporterProps) {
  const boot = useStore($desktopBoot)
  const isApplicationReady = applicationReady ?? !boot.running

  useEffect(() => {
    if (!isApplicationReady) {
      return
    }

    let active = true

    const cancel = scheduleAfterPaint(() => {
      if (active) {
        void Promise.resolve()
          .then(reportHealthy)
          .catch(() => undefined)
      }
    })

    return () => {
      active = false
      cancel()
    }
  }, [isApplicationReady, reportHealthy, scheduleAfterPaint])

  return children
}
