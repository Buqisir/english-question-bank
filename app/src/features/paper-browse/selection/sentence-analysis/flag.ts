const mode = import.meta.env.VITE_EQB_SENTENCE_ANALYSIS

// Health check S9 (Owner 2026-12-09): sentence analysis is off in production, which
// holds no model key. Builds show the button only when VITE_EQB_SENTENCE_ANALYSIS is
// 'api' or 'fixture'; the server additionally needs QUESTION_BANK_SENTENCE_ANALYSIS_ENABLED.
export const SENTENCE_ANALYSIS_ENABLED = mode === 'api' || mode === 'fixture'

export const SENTENCE_ANALYSIS_MODE: 'fixture' | 'api' = mode === 'fixture' ? 'fixture' : 'api'
