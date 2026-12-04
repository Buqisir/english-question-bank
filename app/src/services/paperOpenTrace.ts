// The benchmark installs this marker before navigation. Normal visits do not
// allocate Performance entries or expose request URLs.
export function tracePaperOpen(name: string, detail?: { url?: string; after?: readonly string[]; afterBootstrap?: boolean }) {
  if (typeof window !== 'undefined' && '__bench' in window) performance.mark(`eqb-paper-open:${name}`, { detail })
}
