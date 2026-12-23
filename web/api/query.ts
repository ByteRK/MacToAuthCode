export type QueryValue = string | number | boolean | null | undefined | Array<string | number>

/** Build a query string while omitting empty filters and preserving deterministic order. */
export function toQuery(params: Record<string, QueryValue>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) {
      const filtered = value.filter((item) => item !== '')
      if (filtered.length) query.set(key, filtered.map(String).join(','))
      continue
    }
    query.set(key, String(value))
  }
  return query.toString()
}

export function withQuery(url: string, params: Record<string, QueryValue>) {
  const query = toQuery(params)
  return query ? `${url}?${query}` : url
}
