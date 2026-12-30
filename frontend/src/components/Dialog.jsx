import { useEffect, useRef } from 'react'

const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// A modal that keeps keyboard focus inside, closes on Escape when onClose is
// given, and hands focus back to where it was when it closes.
export default function Dialog({ label, onClose, children, className = 'max-w-md' }) {
  const panel = useRef(null)
  const close = useRef(onClose)

  useEffect(() => {
    close.current = onClose
  }, [onClose])

  useEffect(() => {
    const previous = document.activeElement
    // A field with autoFocus already has the focus.
    if (!panel.current.contains(document.activeElement)) panel.current.focus()

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        close.current?.()
        return
      }
      if (event.key !== 'Tab') return

      const items = [...panel.current.querySelectorAll(FOCUSABLE)]
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement

      if (!first) {
        event.preventDefault()
      } else if (event.shiftKey && (active === first || active === panel.current)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      } else if (!panel.current.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      previous?.focus?.()
    }
  }, [])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`w-full ${className} max-h-[90vh] overflow-y-auto rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] p-6`}
      >
        {children}
      </div>
    </div>
  )
}
