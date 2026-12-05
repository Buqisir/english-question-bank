export type ListeningPresentationGroup = {
  readonly groupType: 'listening'
  readonly firstSectionPlayback?: 'once_explicit' | 'twice_default'
  readonly sourcePresentation?: {
    readonly instruction: { readonly text: string }
    readonly headings?: ReadonlyArray<{ readonly instructionId: string; readonly text: string }>
    readonly opening?: { readonly transferNotice: string }
    readonly example?: { readonly state: 'not_supplied' }
      | ({ readonly state: 'provided' } & NonNullable<ListeningPresentation['example']>)
  }
  /** A draft's renumbered listening Group keeps its source lead number here. */
  readonly sourceLeadQuestionNo?: number
  readonly questions: ReadonlyArray<{ readonly questionId: string; readonly questionNo: number }>
  readonly segments: ReadonlyArray<{
    readonly segmentId: string
    readonly questionIds: ReadonlyArray<string>
  }>
}
export type ListeningPresentation = {
  readonly partHeading: string | null
  readonly transferNotice: string | null
  readonly sectionHeading: string
  readonly instruction: string
  readonly example: null | {
    readonly stem: string
    readonly options: ReadonlyArray<{ readonly label: string; readonly text: string }>
    readonly answer: string
  }
  readonly segmentCues: ReadonlyArray<{ readonly beforeQuestionId: string; readonly text: string }>
}
export const listeningOpening: {
  readonly title: string
  readonly notices: ReadonlyArray<string>
  readonly transferNotice: string
}
export function listeningSegmentCue(segment: ListeningPresentationGroup['segments'][number], ordinal: number, questions: ListeningPresentationGroup['questions']): string
export function projectListeningGroupPresentation(group: ListeningPresentationGroup): ListeningPresentation
export function ownsCompletePaperOpening(consumption: unknown, renderedGroupIds: ReadonlyArray<string>): boolean
export function paperOpeningForConsumption(consumption: unknown): typeof listeningOpening
export function mockPaperCoverName(sourceType: unknown, paperName: unknown, headerTitle?: unknown): string | null
