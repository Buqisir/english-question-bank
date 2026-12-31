export type ExampleClozePart = { text: string; answer?: undefined } | { answer: string; hint: string; text?: undefined }
export function buildExampleCloze(headword: string, example: { english: string; highlight: string }): ExampleClozePart[]
