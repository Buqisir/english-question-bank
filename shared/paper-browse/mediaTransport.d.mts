export function decodePaperBrowseOpen(response: Response, target: {
  paperId: string
  version?: string | null
  reviewRevision?: string | null
}, signal?: AbortSignal): Promise<{ payload: unknown; byteLength: number }>
