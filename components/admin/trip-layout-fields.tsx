"use client"

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { LayoutLang, TripLayoutState } from "@/lib/trip-layout"

// The trip page's structured overview (migration 065), on the trip create and
// edit forms: intro paragraphs, a day-by-day Travel Itinerary and What's
// Included / Not Included. Highlights stay where they were on the form.
//
// Follows the forms' language tabs: English edits the content and the list of
// days; Korean / German edit translations of the same items, with the English
// shown as the placeholder. Days are added, removed and reordered in English.

interface TripLayoutFieldsProps {
  value: TripLayoutState
  onChange: (value: TripLayoutState) => void
  activeLang: LayoutLang
}

function TranslationNote({ lang }: { lang: LayoutLang }) {
  if (lang === "en") return null
  return (
    <span className="ml-1 text-xs text-muted-foreground">({lang.toUpperCase()} translation)</span>
  )
}

function ListEditor({
  label,
  addLabel,
  placeholder,
  items,
  englishItems,
  lang,
  onChange,
}: {
  label: string
  addLabel: string
  placeholder: string
  items: string[]
  englishItems: string[]
  lang: LayoutLang
  onChange: (items: string[]) => void
}) {
  // A translation tab shows one row per English item, so the lists stay aligned.
  const rows = lang === "en" ? items : englishItems.map((_, i) => items[i] ?? "")

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label className="text-base text-foreground">
          {label} (Optional)
          <TranslationNote lang={lang} />
        </Label>
        {lang === "en" && (
          <Button type="button" onClick={() => onChange([...items, ""])} size="sm" variant="outline">
            <Plus className="mr-2 h-4 w-4" />
            {addLabel}
          </Button>
        )}
      </div>
      {rows.length > 0 ? (
        <div className="space-y-2">
          {rows.map((item, index) => (
            <div key={index} className="flex gap-2">
              <Input
                value={item}
                onChange={(e) => {
                  const updated = [...rows]
                  updated[index] = e.target.value
                  onChange(updated)
                }}
                placeholder={lang === "en" ? placeholder : englishItems[index]}
              />
              {lang === "en" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onChange(items.filter((_, i) => i !== index))}
                  className="flex-shrink-0"
                  aria-label="Remove"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {lang === "en" ? "Nothing added yet" : "Add items in English first, then translate them here"}
        </p>
      )}
    </div>
  )
}

export function TripLayoutFields({ value, onChange, activeLang: lang }: TripLayoutFieldsProps) {
  const set = (patch: Partial<TripLayoutState>) => onChange({ ...value, ...patch })

  const updateDay = (index: number, field: "title" | "content", text: string) => {
    const days = value.days.map((day, i) =>
      i === index ? { ...day, [field]: { ...day[field], [lang]: text } } : day,
    )
    set({ days })
  }

  const moveDay = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= value.days.length) return
    const days = [...value.days]
    ;[days[index], days[target]] = [days[target], days[index]]
    set({ days })
  }

  const addDay = () =>
    set({
      days: [
        ...value.days,
        { title: { en: "", ko: "", de: "" }, content: { en: "", ko: "", de: "" } },
      ],
    })

  return (
    <div className="space-y-6 rounded-lg border border-dashed p-4 sm:p-5">
      <div>
        <h3 className="text-base font-semibold text-foreground sm:text-lg">Trip page layout</h3>
        <p className="text-sm text-muted-foreground">
          The sections of the trip page, laid out like a tournament event. Leave the intro empty
          to show the Detailed Overview (or Trip Overview) instead; leave the lists empty to show
          the included / not included options from step 3.
        </p>
      </div>

      {/* Intro */}
      <div className="space-y-2">
        <Label htmlFor="overview_intro" className="text-sm text-foreground sm:text-base">
          Intro (Optional)
          <TranslationNote lang={lang} />
        </Label>
        <Textarea
          id="overview_intro"
          value={value.intro[lang]}
          onChange={(e) => set({ intro: { ...value.intro, [lang]: e.target.value } })}
          placeholder={
            lang === "en"
              ? "Two or three short paragraphs introducing the trip. Separate paragraphs with a blank line."
              : value.intro.en || "Add the intro in English first"
          }
          rows={6}
          className="resize-y"
        />
      </div>

      {/* Travel Itinerary */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <Label className="text-base text-foreground">
            Travel Itinerary (Optional)
            <TranslationNote lang={lang} />
          </Label>
          {lang === "en" && (
            <Button type="button" onClick={addDay} size="sm" variant="outline">
              <Plus className="mr-2 h-4 w-4" />
              Add Day
            </Button>
          )}
        </div>
        {value.days.length > 0 ? (
          <div className="space-y-3">
            {value.days.map((day, index) => (
              <div key={day.id ?? `new-${index}`} className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <span className="w-14 flex-shrink-0 text-sm font-medium text-muted-foreground">
                    Day {index + 1}
                  </span>
                  <Input
                    value={day.title[lang]}
                    onChange={(e) => updateDay(index, "title", e.target.value)}
                    placeholder={lang === "en" ? "e.g., Arrival in Edinburgh" : day.title.en}
                  />
                  {lang === "en" && (
                    <div className="flex flex-shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => moveDay(index, -1)}
                        disabled={index === 0}
                        aria-label="Move day up"
                      >
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => moveDay(index, 1)}
                        disabled={index === value.days.length - 1}
                        aria-label="Move day down"
                      >
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => set({ days: value.days.filter((_, i) => i !== index) })}
                        aria-label="Remove day"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
                <Textarea
                  value={day.content[lang]}
                  onChange={(e) => updateDay(index, "content", e.target.value)}
                  placeholder={
                    lang === "en" ? "What happens this day — one line per activity." : day.content.en
                  }
                  rows={4}
                  className="resize-y"
                />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {lang === "en" ? "No days added yet" : "Add days in English first, then translate them here"}
          </p>
        )}
      </div>

      <ListEditor
        label="What's Included"
        addLabel="Add Item"
        placeholder="e.g., 5 nights at a 5-star hotel"
        items={value.includes[lang]}
        englishItems={value.includes.en}
        lang={lang}
        onChange={(items) => set({ includes: { ...value.includes, [lang]: items } })}
      />

      <ListEditor
        label="What's Not Included"
        addLabel="Add Item"
        placeholder="e.g., International airfare"
        items={value.excludes[lang]}
        englishItems={value.excludes.en}
        lang={lang}
        onChange={(items) => set({ excludes: { ...value.excludes, [lang]: items } })}
      />
    </div>
  )
}
