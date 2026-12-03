export function mySpacePdfStem(value) {
  return String(value || '').trim().replace(/\s+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\.pdf$/i, '')
}
