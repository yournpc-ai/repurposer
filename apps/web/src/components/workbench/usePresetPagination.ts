import { useMemo, useState } from "react"

export function usePresetPagination<T>(items: readonly T[], initialPageSize = 12) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(initialPageSize)

  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const safePage = Math.min(page, pageCount)

  const pageItems = useMemo(() => {
    const start = (safePage - 1) * pageSize
    return items.slice(start, start + pageSize)
  }, [items, safePage, pageSize])

  return {
    page: safePage,
    setPage,
    pageSize,
    setPageSize,
    pageItems,
    total: items.length,
    showPagination: items.length > pageSize,
  }
}
