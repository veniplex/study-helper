"use client"

import * as React from "react"
import { useLocale } from "next-intl"
import { useTheme } from "next-themes"
import { Badge, BentoPage, Button, Chip, ChipRow, SegmentedControl, Toggle } from "@/components/bento"
import { UnitPlayer, type GradingRecord, type LufRenderError } from "@/components/luf"
import { GOLDEN_UNITS, walkBlocks, type LufEvent } from "@/lib/luf"
import { fakeFigure, fakeGrade, GRADER_DELAY_MS, type GraderMode } from "./fakes"

interface LogEntry {
  n: number
  kind: "event" | "grading" | "error" | "dispute" | "speak"
  text: string
}

const GRADER_ITEMS: { value: GraderMode; label: string }[] = [
  { value: "good", label: "Confident" },
  { value: "unsure", label: "Unsure" },
  { value: "failing", label: "Failing" },
  { value: "none", label: "None" },
]

export function UnitsView() {
  const locale = useLocale()
  const { theme = "system", resolvedTheme, setTheme } = useTheme()
  const mounted = React.useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  )
  const [selected, setSelected] = React.useState(GOLDEN_UNITS[0]!.name)
  const [run, setRun] = React.useState(0)
  const [mode, setMode] = React.useState<GraderMode>("good")
  const [figures, setFigures] = React.useState(true)
  const [speech, setSpeech] = React.useState(true)
  const [latex, setLatex] = React.useState(true)
  const [log, setLog] = React.useState<LogEntry[]>([])
  const counter = React.useRef(0)

  const entry = GOLDEN_UNITS.find((g) => g.name === selected) ?? GOLDEN_UNITS[0]!
  const types = React.useMemo(() => [...new Set(walkBlocks(entry.unit).map((l) => l.block.type))], [entry])

  const push = React.useCallback((kind: LogEntry["kind"], text: string) => {
    counter.current += 1
    const n = counter.current
    setLog((l) => [{ n, kind, text }, ...l].slice(0, 200))
  }, [])

  const onEvent = React.useCallback(
    (e: LufEvent) => {
      const { type, ...rest } = e
      push("event", `${type} ${JSON.stringify(rest)}`)
    },
    [push],
  )
  const onError = React.useCallback((e: LufRenderError) => push("error", `${e.code}${e.blockId ? ` ${e.blockId}` : ""}: ${e.message}`), [push])
  const onGrading = React.useCallback(
    (r: GradingRecord) => push("grading", `${r.blockId} by ${r.by}${r.reason ? ` (${r.reason})` : ""}: ${r.score} of ${r.maxScore}`),
    [push],
  )

  const restart = (name?: string) => {
    if (name) setSelected(name)
    setRun((r) => r + 1)
    setLog([])
    counter.current = 0
  }

  return (
    <BentoPage className="flex flex-col gap-[var(--space-6)] pt-[var(--space-6)] pb-[var(--space-10)]">
      <header className="flex flex-col gap-[var(--space-3)]">
        <p className="bp-label-md m-0 text-muted-foreground">Design system</p>
        <h1 className="bp-title-lg m-0">Learning units</h1>
        <p className="bp-text-md m-0 max-w-prose text-muted-foreground">
          Every golden unit, played by the one renderer from its JSON alone. Development only: this route returns 404 in
          production. Resolved theme: <strong data-testid="resolved-theme">{mounted ? resolvedTheme : "..."}</strong>.
        </p>
        <div className="max-w-sm">
          <SegmentedControl
            label="Theme"
            value={mounted ? theme : "system"}
            onValueChange={setTheme}
            items={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </div>
      </header>

      <section aria-labelledby="units-h" className="flex flex-col gap-[var(--space-3)]">
        <h2 id="units-h" className="bp-title-md m-0">
          Units
        </h2>
        <ChipRow>
          {GOLDEN_UNITS.map((g) => (
            <Chip key={g.name} pressed={g.name === selected} onClick={() => restart(g.name)}>
              {g.name}
            </Chip>
          ))}
        </ChipRow>
        <p className="bp-text-sm m-0 text-muted-foreground">
          {entry.field} · {entry.unit.pattern} · {entry.unit.steps.length} steps · language {entry.unit.language}
        </p>
        <div className="flex flex-wrap gap-[var(--space-2)]" aria-label="Block types in this unit" role="list">
          {types.map((t) => (
            <span key={t} role="listitem">
              <Badge variant="soft">{t}</Badge>
            </span>
          ))}
        </div>
      </section>

      <section aria-labelledby="opts-h" className="flex flex-col gap-[var(--space-3)] rounded-xl bg-surface p-5">
        <h2 id="opts-h" className="bp-title-md m-0">
          Simulation
        </h2>
        <div className="max-w-xl">
          <SegmentedControl label={`Grader (answers after ${GRADER_DELAY_MS} ms)`} value={mode} onValueChange={setMode} items={GRADER_ITEMS} />
        </div>
        <div className="flex flex-wrap gap-x-[var(--space-5)] gap-y-[var(--space-1)]">
          <Toggle kind="switch" label="Figures available" checked={figures} onChange={(e) => setFigures(e.target.checked)} />
          <Toggle kind="switch" label="Speech input" checked={speech} onChange={(e) => setSpeech(e.target.checked)} />
          <Toggle kind="switch" label="LaTeX" checked={latex} onChange={(e) => setLatex(e.target.checked)} />
        </div>
        <div>
          <Button type="button" variant="secondary" size="sm" onClick={() => restart()}>
            Restart unit
          </Button>
        </div>
      </section>

      <div className="grid gap-[var(--space-5)] lg:grid-cols-[minmax(0,720px)_minmax(0,1fr)]">
        <div className="min-w-0">
          <UnitPlayer
            key={`${entry.name}-${run}-${latex}`}
            unit={entry.unit}
            locale={locale}
            latex={latex}
            onEvent={onEvent}
            onError={onError}
            onGrading={onGrading}
            onDispute={(blockId) => push("dispute", `${blockId} disputed`)}
            gradeOpenBlock={mode === "none" ? undefined : (block, answer, ctx) => fakeGrade(block, answer, mode, ctx.signal)}
            renderFigure={figures ? fakeFigure : undefined}
            resolveSource={(s) => `/${locale}/styleguide/units#source-${s.chunk_id}`}
            onSpeak={speech ? async ({ blockId }) => {
              push("speak", `${blockId} spoken`)
              return "This was spoken instead of typed."
            } : undefined}
            finishedAction={
              <Button type="button" variant="onTile" className="w-full" onClick={() => restart()}>
                Play again
              </Button>
            }
          />
        </div>

        <section aria-labelledby="log-h" className="flex min-w-0 flex-col gap-[var(--space-2)]">
          <div className="flex items-center justify-between gap-[var(--space-3)]">
            <h2 id="log-h" className="bp-title-md m-0">
              Event log
            </h2>
            <Button type="button" variant="ghost" size="sm" onClick={() => setLog([])}>
              Clear
            </Button>
          </div>
          <ol className="m-0 flex list-none flex-col gap-1 rounded-xl bg-surface p-3 pl-3" aria-label="Events, newest first" style={{ maxHeight: 560, overflowY: "auto" }}>
            {log.length === 0 && <li className="bp-text-sm text-muted-foreground">Nothing yet. Play the unit.</li>}
            {log.map((l) => (
              <li key={l.n} className="bp-text-sm break-words" style={{ fontFamily: "var(--font-geist-mono, monospace)" }}>
                <strong>{l.kind}</strong> {l.text}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </BentoPage>
  )
}
