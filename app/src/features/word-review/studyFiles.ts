import { useEffect, useState } from 'react'

/** 这一份要用的图和录音先取好，留在内存里：路上断网也能看图、能听。没取到的照原地址去要。 */
export function createStudyFiles() {
  const urls = new Map<string, string>()
  const asked = new Set<string>()
  return {
    prepare(paths: readonly string[]) {
      for (const path of paths) {
        if (asked.has(path)) continue
        asked.add(path)
        fetch(path).then(response => {
          if (!response.ok) throw new Error(String(response.status))
          return response.blob()
        }).then(blob => { urls.set(path, URL.createObjectURL(blob)) }).catch(() => { asked.delete(path) })
      }
    },
    urlOf: (path: string) => urls.get(path) ?? path,
    dispose() {
      for (const url of urls.values()) URL.revokeObjectURL(url)
      urls.clear()
      asked.clear()
    },
  }
}
export type StudyFiles = ReturnType<typeof createStudyFiles>

export function useStudyFiles() {
  const [files] = useState(createStudyFiles)
  useEffect(() => () => files.dispose(), [files])
  return files
}
