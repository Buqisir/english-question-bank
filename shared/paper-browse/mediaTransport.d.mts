export function resolveScreenFigureMarker<T extends { groupId?: string; placeholderMarker: string }>(
  text: string, figures: ReadonlyArray<T>, groupId: string,
): { kind: 'figure'; figure: T } | { kind: 'placeholder'; marker: string } | null
export function decodePaperBrowseOpen(response: Response, target: {
  paperId: string
  version?: string | null
  reviewRevision?: string | null
}, signal?: AbortSignal): Promise<{ payload: unknown; figuresByIndex: Map<number, Blob> }>
