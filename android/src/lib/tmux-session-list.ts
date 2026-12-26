export function normalizeRemoteTmuxSessionNames(sessionNames: unknown): string[] {
return (!Array.isArray(sessionNames)) ? ([]) : ([...new Set(
    sessionNames
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean),
  )].sort((left, right) => left.localeCompare(right)));
}
