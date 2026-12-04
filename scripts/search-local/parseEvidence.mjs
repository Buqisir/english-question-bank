export function projectConditionValues(conditions, project = (value) => value) {
  return Object.fromEntries(Object.entries(Object.groupBy(conditions, ({ kind }) => kind))
    .map(([kind, items]) => {
      const values = items.map(({ value }) => project(value, kind))
      return [kind, values.length === 1 ? values[0] : values]
    }))
}

export function sourceSpansMatch(query, { conditions, residualParts, notices }) {
  return [...conditions, ...residualParts, ...notices.filter((notice) => 'span' in notice || 'raw' in notice)]
    .every(({ raw, span }) => {
      if (!Array.isArray(span) || span.length !== 2) return false
      const [start, end] = span
      return Number.isInteger(start) && Number.isInteger(end) && 0 <= start && start < end
        && end <= query.length && query.slice(start, end) === raw
    })
}
