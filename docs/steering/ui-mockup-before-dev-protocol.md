---
inclusion: auto
---

# UI mockup before DEV protocol

Scope: applies to important UI, layout, and visual decisions in the
`Buqisir/english-question-bank` repository. This protocol exists to
reduce rework when a feature depends on spatial proportion, reading
flow, or visual trust.

For important UI decisions, show the Owner the options and let the Owner select,
reject or revise the direction before committing to it. Use mockups or the real
page according to which best demonstrates the decision.

---

## 1. When to use this protocol

Use this protocol before DEV when the task involves:

- major page layout changes
- paper / rail / side panel / right panel balance
- sticky headers, hover rails, drawers, popovers, overlays, or sidebars
- visual hierarchy that affects teacher trust
- product states that are hard to describe in text
- peer feedback about spacing, color, size, or "feel"
- the user says "我感觉不对但说不清", "先看图", "先生图",
  "出个比例图", or equivalent

Especially apply it to PaperSurface and Paper Intelligence surfaces,
where small layout choices can affect whether the page feels like a
real teacher workbench or an AI toy.

## 2. When NOT to use it

Usually skip image mockups for:

- typo fixes
- pure data/model/adapter work
- verify-script-only work
- small CSS bug fixes with an obvious single outcome
- backend/server changes
- refactors that do not change visible UI

If the visual direction is already approved and the change is purely
mechanical, go straight to DEV.

## 3. Owner selection and stop rule

Present usable options for the Owner to choose, reject or revise. Stop after two
rounds without convergence and return to the decision that needs clarification.
The remaining workflow is up to the Agent. （试行，Owner 2026-12-04 同意，到期 2026-12-18，见 [BUB-344](https://linear.app/bubububu/issue/BUB-344)。）

During the trial, judge the samples by what the Owner sees. If the Owner says their
quality has declined, restore the prior rule that day and record the reason in
BUB-344. The trial expires unless the Owner explicitly adopts it after review.
If activation is later than December 4, the responsible handoff records the actual
start and end dates in BUB-344 and counts two weeks from activation.

## 4. Recommended mockup set

For layout work, prefer a small set like:

1. current problem view, or conservative option
2. recommended target default state
3. expanded / active interaction state
4. aggressive option, anti-pattern, or before-vs-after comparison

For responsive work, the Agent may present desktop and breakpoint samples
together or in sequence. Keep the Owner selection and two-round stop rule above.
Verify the real page at the relevant breakpoints after implementation.

## 5. Mockup rules

Mockups should be:

- proportional, not decorative
- labeled in Chinese when they are for product discussion
- clear about what is paper, rail, gutter, panel, popover, or overlay
- explicit about default state vs active / hover / focus state
- honest about what may temporarily overlay content

Mockups are discussion artifacts. They are NOT production assets and
must not be added to the app bundle unless the user explicitly asks.

## 6. Turning mockups into DEV prompts

When using a DEV prompt, translate the
image into concrete constraints:

- which container changes
- which files are allowed / forbidden
- default state
- hover / focus / active state
- expected widths, max-widths, gaps, and z-index relationships
- what must not move or regress
- browser QA checklist

Do not tell DEV to "make it like the image" without hard constraints.
The image aligns intent; the prompt defines implementation.

## 7. Relationship to QA

Image approval does not replace browser QA.

After implementation, still verify the real page:

- screenshots / visual inspection
- computed styles for key colors and z-index
- DOMRect checks for popovers and sticky anchors
- scroll behavior
- responsive breakpoints

The purpose of mockups is to reduce avoidable rework before code, not
to waive verification after code.

## 8. Product principle

For this product, important UI should preserve the teacher's reading
flow:

- the paper remains visually primary
- AI support is hidden by default but one gesture away
- panels should feel like a workbench, not a floating admin card
- layout choices must support teacher trust, not only fit the pixels
