/**
 * The editor loads a group's region as the API shows it, which passes the
 * stored value through displayPaperRegion: an import note arrives as '' and
 * a region with extra spaces arrives tidied. Sending that back would
 * overwrite sources.region, so an edit sends a region only when the owner
 * typed a new, non-empty one. undefined means "keep the stored value".
 */
export function regionForSave(
  mode: 'create' | 'edit',
  loadedRegion: string,
  formRegion: string,
): string | undefined {
  if (mode !== 'edit') return formRegion
  if (formRegion === loadedRegion || !formRegion.trim()) return undefined
  return formRegion
}
