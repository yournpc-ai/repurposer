import { useEffect, useRef, useState } from "react"

/** Arrow keys move the highlight while focus stays in the composer. */
export function usePickerNavigation(query: string, count: number) {
  const listRef = useRef<HTMLDivElement>(null)
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    setActiveIndex(0)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [query])

  useEffect(() => {
    if (activeIndex >= count) setActiveIndex(0)
  }, [activeIndex, count])

  function move(delta: number) {
    if (!count) return
    const next = (activeIndex + delta + count) % count
    setActiveIndex(next)
    const row = listRef.current?.querySelector<HTMLElement>(`[data-picker-index="${next}"]`)
    row?.scrollIntoView?.({ block: "nearest" })
  }

  return { listRef, activeIndex, setActiveIndex, move }
}
