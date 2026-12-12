/**
 * Browser side of the "Translate all" buttons on Admin → Courses.
 *
 * One server run only fits ~200 s of work (lib/translate-all-response.ts), so
 * the job is split into runs: each picks up only what's still missing, and
 * the next one starts as soon as a run ends with rows left. Stops when
 * nothing is left, when a run gets nothing done (a field that keeps failing
 * can't loop forever), or after MAX_RUNS. The tab has to stay open.
 */

type RunResult = { total: number; translated: number; errors: number; remaining: number }

export type TranslateAllProgress = { completed: number; total: number; message: string }

const MAX_RUNS = 20

async function runOnce(
  url: string,
  languages: string[],
  skipIds: string[],
  onProgress: (completed: number, runTotal: number) => void,
): Promise<{ message: string; results: RunResult; progressed: boolean }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ languages, skipIds }),
  })

  if (!response.ok) {
    const contentType = response.headers.get('content-type')
    if (contentType?.includes('application/json')) {
      const errorData = await response.json()
      throw new Error(errorData.error || 'Translation failed')
    }
    throw new Error(`Server error: ${response.status} ${response.statusText}`)
  }

  // JSON when nothing is left to translate, otherwise an event stream.
  if (response.headers.get('content-type')?.includes('application/json')) {
    const data = await response.json()
    return { message: data.message, results: data.results, progressed: false }
  }

  const reader = response.body?.getReader()
  if (!reader) throw new Error('No response body')
  const decoder = new TextDecoder()
  let buffer = ''
  let completed = 0
  let runTotal = 0
  let final: { message: string; results: RunResult } | null = null

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    // An event can be split across chunks: only parse complete lines.
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      try {
        const data = JSON.parse(line.slice(6))
        if (data.type === 'progress') {
          completed = data.completed
          runTotal = data.total
          onProgress(completed, runTotal)
        } else if (data.type === 'complete') {
          final = { message: data.message, results: data.results }
        }
      } catch {
        // Ignore malformed lines
      }
    }
  }

  if (final) return { ...final, progressed: final.results.translated > 0 }
  // The run was cut off before it could report (e.g. the function timed
  // out). Whatever it saved stays saved; the next run carries on.
  return {
    message: 'The run stopped before it finished.',
    results: { total: runTotal, translated: completed, errors: 0, remaining: Math.max(runTotal - completed, 1) },
    progressed: completed > 0,
  }
}

/**
 * Runs "Translate all" at `url` until it's done. `noun` is plural ("trips");
 * `skipIds` are rows the admin unticked, left alone on every run.
 * Resolves with the message to show; throws on a refused request.
 */
export async function runTranslateAll(
  url: string,
  languages: string[],
  noun: string,
  onProgress: (progress: TranslateAllProgress) => void,
  skipIds: string[] = [],
): Promise<string> {
  let firstTotal = 0
  let translatedOverall = 0
  let last: Awaited<ReturnType<typeof runOnce>> | null = null

  for (let run = 1; run <= MAX_RUNS; run++) {
    last = await runOnce(url, languages, skipIds, (completed, runTotal) => {
      if (run === 1) firstTotal = runTotal
      // Rows finished in earlier runs no longer appear in this run's total.
      const done = Math.max(firstTotal - runTotal, 0) + completed
      onProgress({
        completed: done,
        total: firstTotal,
        message:
          run === 1
            ? `Translating ${noun}... (${done}/${firstTotal})`
            : `Translating ${noun}, part ${run}... (${done}/${firstTotal}) — keep this page open`,
      })
    })
    translatedOverall += last.results.translated
    if (last.results.remaining === 0 && last.results.errors === 0) break // all done
    if (!last.progressed) break // nothing moved: stop rather than loop
  }

  if (!last) return ''
  const { remaining, errors } = last.results
  if (remaining === 0 && errors === 0) {
    return translatedOverall > 0
      ? `Done: translated ${translatedOverall} ${noun}. Every one is now fully translated.`
      : last.message
  }
  return `Stopped: translated ${translatedOverall} ${noun}, but ${remaining + errors} still have fields that could not be translated. ${last.message}`
}
