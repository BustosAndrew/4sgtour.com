"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Languages, Loader2 } from "lucide-react"
import { runTranslateAll, type TranslateAllProgress } from "@/lib/run-translate-all"

/**
 * Admin → Courses → "Translate all" (trips or tournament events). Lists every
 * item still missing Korean / German translations; the admin unticks the ones
 * to skip, then the run fills in what's missing for the rest — existing
 * translations are never overwritten. The run is split into server runs by
 * runTranslateAll(), so the dialog stays open (and can't be closed) until it
 * finishes.
 */

type Item = { id: string; title: string; missing: number }
type Lang = "ko" | "de"

interface TranslateAllDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** e.g. "/api/admin/translate-trips" — GET lists, POST translates. */
  url: string
  /** Plural, lower case: "trips", "events". */
  noun: string
  /** Called after a run that translated something, to refresh the page. */
  onFinished?: () => void
}

const LANGUAGE_NAMES: Record<Lang, string> = { ko: "Korean", de: "German" }

export function TranslateAllDialog({ open, onOpenChange, url, noun, onFinished }: TranslateAllDialogProps) {
  const [languages, setLanguages] = useState<Record<Lang, boolean>>({ ko: true, de: true })
  const [items, setItems] = useState<Item[] | null>(null)
  const [complete, setComplete] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState("")
  const [isRunning, setIsRunning] = useState(false)
  const [progress, setProgress] = useState<TranslateAllProgress | null>(null)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)

  const selectedLanguages = (Object.keys(languages) as Lang[]).filter((l) => languages[l])

  const load = useCallback(async () => {
    const langs = (Object.keys(languages) as Lang[]).filter((l) => languages[l])
    if (langs.length === 0) {
      setItems([])
      return
    }
    setItems(null)
    setLoadError(null)
    try {
      const response = await fetch(`${url}?languages=${langs.join(",")}`)
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || `Server error ${response.status}`)
      setItems(data.items)
      setComplete(data.complete)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load the list")
      setItems([])
    }
  }, [url, languages])

  useEffect(() => {
    if (open) load()
  }, [open, load])

  // Opening again starts fresh.
  useEffect(() => {
    if (open) {
      setResult(null)
      setProgress(null)
      setFilter("")
    }
  }, [open])

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (items || []).filter((i) => !q || i.title.toLowerCase().includes(q))
  }, [items, filter])

  const included = (items || []).filter((i) => !skipped.has(i.id))
  const includedFields = included.reduce((n, i) => n + i.missing, 0)

  const setSkip = (ids: string[], skip: boolean) =>
    setSkipped((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        if (skip) next.add(id)
        else next.delete(id)
      }
      return next
    })

  const handleTranslate = async () => {
    if (isRunning || included.length === 0 || selectedLanguages.length === 0) return
    setIsRunning(true)
    setResult(null)
    setProgress(null)
    // Skip everything unticked, including items not shown by the filter.
    const skipIds = (items || []).filter((i) => skipped.has(i.id)).map((i) => i.id)
    try {
      const message = await runTranslateAll(url, selectedLanguages, noun, setProgress, skipIds)
      setResult({ ok: !message.startsWith("Stopped"), message })
      onFinished?.()
    } catch (error) {
      const text = error instanceof Error ? error.message : "Failed to connect to translation service"
      const message =
        text.includes("credit") || text.includes("402")
          ? "AI Gateway credits are exhausted. Refill them in the Vercel dashboard, then try again."
          : text.includes("rate limit") || text.includes("429")
            ? "Rate limit exceeded. Wait a moment and try again."
            : `Error: ${text}`
      setResult({ ok: false, message })
    } finally {
      setIsRunning(false)
      setProgress(null)
      load()
    }
  }

  const handleOpenChange = (next: boolean) => {
    if (!next && isRunning) return // a run in progress needs the dialog open
    onOpenChange(next)
  }

  const percent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.completed / progress.total) * 100)) : 0

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Languages className="h-5 w-5" />
            Translate all {noun}
          </DialogTitle>
          <DialogDescription>
            Fills in missing translations. Existing translations are kept. Untick anything you want to skip.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Languages */}
          <div className="flex items-center gap-4 text-sm">
            <span className="font-medium text-gray-700">Translate into</span>
            {(Object.keys(LANGUAGE_NAMES) as Lang[]).map((lang) => (
              <label key={lang} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={languages[lang]}
                  disabled={isRunning}
                  onChange={(e) => setLanguages((prev) => ({ ...prev, [lang]: e.target.checked }))}
                  className="h-4 w-4 rounded border-gray-300"
                />
                {LANGUAGE_NAMES[lang]}
              </label>
            ))}
          </div>

          {/* What needs translating */}
          {items === null ? (
            <div className="flex items-center gap-2 py-6 text-sm text-gray-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking what needs translating...
            </div>
          ) : loadError ? (
            <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{loadError}</p>
          ) : selectedLanguages.length === 0 ? (
            <p className="text-sm text-gray-500">Pick at least one language.</p>
          ) : items.length === 0 ? (
            <p className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
              All {complete} {noun} are fully translated.
            </p>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-700">
                  {items.length} need translation · {complete} complete
                </span>
                <span className="space-x-3">
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => setSkip(visible.map((i) => i.id), false)}
                    className="text-[#274C77] hover:underline disabled:opacity-50"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => setSkip(visible.map((i) => i.id), true)}
                    className="text-[#274C77] hover:underline disabled:opacity-50"
                  >
                    Select none
                  </button>
                </span>
              </div>
              {items.length > 8 && (
                <Input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={`Filter ${noun}...`}
                  disabled={isRunning}
                />
              )}
              <ul className="max-h-72 divide-y overflow-y-auto rounded-md border border-gray-200">
                {visible.map((item) => (
                  <li key={item.id}>
                    <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2 hover:bg-gray-50">
                      <input
                        type="checkbox"
                        checked={!skipped.has(item.id)}
                        disabled={isRunning}
                        onChange={(e) => setSkip([item.id], !e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300"
                      />
                      <span className="min-w-0 flex-1 text-sm text-gray-800">{item.title}</span>
                      <span className="shrink-0 text-xs tabular-nums text-gray-500">
                        {item.missing} field{item.missing === 1 ? "" : "s"}
                      </span>
                    </label>
                  </li>
                ))}
                {visible.length === 0 && <li className="px-3 py-2 text-sm text-gray-500">No match.</li>}
              </ul>
            </div>
          )}

          {/* Progress */}
          {isRunning && (
            <div className="space-y-2 rounded-md border border-gray-200 bg-gray-50 p-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-gray-700">{progress?.message ?? "Starting..."}</span>
                <span className="tabular-nums text-gray-500">{progress ? `${percent}%` : ""}</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
                <div
                  className="h-full rounded-full bg-[#274C77] transition-all duration-300"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <p className="text-xs text-gray-500">Keep this window open until it finishes.</p>
            </div>
          )}

          {result && (
            <p
              className={`rounded-md border p-3 text-sm ${
                result.ok ? "border-green-200 bg-green-50 text-green-700" : "border-amber-200 bg-amber-50 text-amber-800"
              }`}
            >
              {result.message}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={isRunning}>
            Close
          </Button>
          <Button
            onClick={handleTranslate}
            disabled={isRunning || !items || included.length === 0 || selectedLanguages.length === 0}
            className="bg-[#274C77] hover:bg-[#274C77]/90"
          >
            {isRunning ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Translating...
              </>
            ) : (
              <>
                <Languages className="mr-2 h-4 w-4" />
                Translate {included.length} {noun}
                {includedFields > 0 ? ` (${includedFields} fields)` : ""}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
