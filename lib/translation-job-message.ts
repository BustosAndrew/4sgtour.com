import type { JobResult } from '@/lib/translate-job'

/**
 * The final stream event of the per-trip / per-event Translate dialog
 * (components/admin/translate-dialog.tsx), from a runTranslationJob() result:
 * `error` when nothing was saved because a model call threw (e.g. AI Gateway
 * credits exhausted — the dialog maps its code to a message), otherwise
 * `complete`, partial when some fields failed or weren't reached in time.
 */
export function translationJobMessage(options: {
  result: JobResult
  totalRequested: number
  skippedUpToDate: number
  /** e.g. "Korean & German" */
  targetNames: string
}) {
  const { result, totalRequested, skippedUpToDate, targetNames } = options
  const { applied, failed, notReached, firstError } = result

  if (applied === 0 && firstError) {
    const e = firstError as { message?: string; code?: string; status?: number }
    return {
      type: 'error',
      error: e?.message || 'Translation failed',
      code: e?.code || 'TRANSLATION_ERROR',
      status: e?.status || 500,
    }
  }

  const partial = failed.length > 0 || notReached.length > 0
  const skippedNote =
    skippedUpToDate > 0 ? ` ${skippedUpToDate} field(s) were already up to date and were skipped.` : ''
  let message: string
  if (!partial) {
    message = `Translated ${applied} fields to ${targetNames}.${skippedNote}`
  } else {
    const parts = [`Translated ${applied}/${totalRequested} fields to ${targetNames}.`]
    if (failed.length > 0) parts.push(`${failed.length} field(s) could not be translated.`)
    if (notReached.length > 0) parts.push(`${notReached.length} field(s) weren't reached before the time limit.`)
    parts.push('Click Translate again to finish — only what is still missing is redone.')
    message = parts.join(' ') + skippedNote
  }

  return {
    type: 'complete',
    success: applied > 0 || !partial,
    partial,
    message,
    fieldsRequested: totalRequested,
    fieldsUpdated: applied,
    skipped: skippedUpToDate,
    failedFields: [...new Set([...failed, ...notReached].map((u) => `${u.label} (${u.lang})`))],
  }
}
