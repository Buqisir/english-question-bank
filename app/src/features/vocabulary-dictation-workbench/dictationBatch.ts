import type { VocabularyDictationTaskDto } from '../../services/vocabulary.ts'

export type DictationBatch<Input, Task = VocabularyDictationTaskDto> = { key: string; inputs: Input[]; created: Task[]; running?: Promise<Task[]> }

/**
 * 一批词分成几份听写，一份一份生成。中途失败时整批留在 batchRef 里：同一个 key 再来一次，
 * 沿用当时冻结的词序、标题、日期和来源，从没生成的那份接着做，已生成的不重复。
 * 同一批正在生成时再来一次（双击），等的是同一次，不会多出一份。
 * key 要用打乱前的词，写进是否打乱，不能用打乱后的顺序。
 */
export function runDictationBatch<Input, Task>({ batchRef, key, makeInputs, create, onCreated }: {
  batchRef: { current: DictationBatch<Input, Task> | null }
  key: string
  makeInputs: () => Input[]
  create: (input: Input) => Promise<Task>
  onCreated: (task: Task) => void
}): Promise<Task[]> {
  if (batchRef.current?.key !== key) batchRef.current = { key, inputs: makeInputs(), created: [] }
  const batch = batchRef.current
  batch.running ??= (async () => {
    while (batch.created.length < batch.inputs.length) {
      const task = await create(batch.inputs[batch.created.length])
      batch.created.push(task)
      onCreated(task)
    }
    if (batchRef.current === batch) batchRef.current = null
    return batch.created
  })().finally(() => { batch.running = undefined })
  return batch.running
}

/** 失败提示：已经生成了几份，再点一次会接着做。 */
export function dictationBatchFailure(batch: { created: unknown[] } | null, fallback: string) {
  return batch?.created.length ? `已生成 ${batch.created.length} 份，剩下的没生成。再点一次接着生成。` : fallback
}
