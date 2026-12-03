export function mySpacePdfStem(value) {
  return String(value || '').trim().replace(/\s+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\.pdf$/i, '')
}

export function mySpaceRenameTitle(value) {
  const title = mySpacePdfStem(value).trim()
  return /[^.\s-]/.test(title) ? title : null
}
