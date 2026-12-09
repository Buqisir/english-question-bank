export type CanonicalInlineTextNode = {
  readonly kind: 'text'
  readonly nodeId: string
  readonly text: string
}

export type AbcdOption<Label extends 'A' | 'B' | 'C' | 'D'> = {
  readonly optionId: string
  readonly label: Label
  readonly content: readonly CanonicalInlineTextNode[]
}

export type AbcdOptionSet = {
  readonly owner: 'question'
  readonly questionId?: string
  readonly options: readonly [
    AbcdOption<'A'>,
    AbcdOption<'B'>,
    AbcdOption<'C'>,
    AbcdOption<'D'>,
  ]
}

export type AbcdPlacement = {
  readonly optionId: string
  readonly label: 'A' | 'B' | 'C' | 'D'
  readonly row: number
  readonly column: number
  readonly startTwip: number
  readonly continuationStartTwip: number | null
  readonly hardBreaks: number
  readonly advanceTwip: number
  readonly unbreakableAdvanceTwip: number
  readonly renderedText: string
}

export type SelectedAbcdLayoutPlan = {
  readonly status: 'selected'
  readonly mode: 'four_columns' | 'two_by_two' | 'one_column'
  readonly rowCount: 1 | 2 | 4
  readonly columnCount: 1 | 2 | 4
  readonly rulesetRef: {
    readonly id: string
    readonly digest: string
    readonly shapingImplementationDigest: string
    readonly fontMetricsDigest: string
    readonly rendererTypographyDigest: string
  }
  readonly rowWidthTwip: number
  readonly questionStemAndOuterOptionBlockStartTwip: number
  readonly placementSignature: string
  readonly placements: readonly AbcdPlacement[]
}

export type AbcdLayoutResult =
  | SelectedAbcdLayoutPlan
  | {
      readonly status: 'not_applicable'
      readonly reason: 'selector_requires_one_question_owned_A_B_C_D_set'
    }
  | {
      readonly status: 'needs_review'
      readonly reason:
        | 'one_column_contains_unrenderable_unbreakable_content'
        | 'fixed_four_column_contains_unrenderable_content'
    }


export function layoutAbcdOptionSet(
  optionSet: AbcdOptionSet,
  rulesetId?: 'abcd-option-layout-v1' | 'abcd-option-layout-v2',
): AbcdLayoutResult
export function layoutAbcdOptionGroup(
  optionSets: readonly AbcdOptionSet[],
  rulesetId?: 'abcd-option-layout-v1' | 'abcd-option-layout-v2',
): AbcdLayoutResult[]
export function layoutFixedFourColumnClozeOptionSet(
  optionSet: AbcdOptionSet,
): AbcdLayoutResult
export function abcdPlacementSignature(plan: SelectedAbcdLayoutPlan): string
export function translateAbcdPlanToPointPlacement(
  plan: SelectedAbcdLayoutPlan,
): object
export function abcdGlyphAdvanceUnits(character: string): number
export const abcdLayoutRules: Readonly<Record<string, string | number>>
export const adaptiveAbcdLayoutRules: Readonly<Record<string, string | number>>
