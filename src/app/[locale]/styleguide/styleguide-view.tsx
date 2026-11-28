"use client"

import * as React from "react"
import { useTheme } from "next-themes"
import { Plus, ChevronLeft, Play, X, Search, Mail } from "lucide-react"
import { toast } from "sonner"

import {
  Avatar as BentoAvatar,
  Banner,
  BentoGrid,
  BentoPage,
  ChatBubble,
  ChatThread,
  Chip,
  ChipRow,
  ConfidencePicker,
  type Confidence,
  DateField,
  Dots,
  Dropzone,
  ExamTile,
  Flashcard,
  GridItem,
  IconButton,
  List,
  Meter,
  PhaseTimeline,
  ProgressBar,
  QuizOption,
  RatingBar,
  ReadinessRing,
  Row,
  RowTrail,
  SegmentedControl,
  Sheet as BentoSheet,
  SheetPanel,
  Skeleton as BentoSkeleton,
  Slider,
  SourcePill,
  StatRow,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabBar,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  TextField,
  TimeField,
  Tile,
  TileEyebrow,
  TileMeta,
  TileTitle,
  TileValue,
  Toast,
  Toggle,
  TopBar,
  TopicStatus,
  UnitFrame,
  WeekBars,
} from "@/components/bento"
import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuGroupLabel,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { EmptyState as UiEmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/* Helpers --------------------------------------------------------------------- */

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="flex flex-col gap-[var(--space-4)]">
      <div>
        <h2 id={`${id}-h`} className="bp-title-md m-0">
          {title}
        </h2>
        {note && <p className="bp-text-md m-0 mt-1 max-w-prose text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  )
}

/** A neutral stage that fits the phone width the components are specified for. */
function Phone({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={`flex w-full max-w-[350px] flex-col gap-[var(--space-3)] ${className ?? ""}`}>{children}</div>
}

function Row2({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-[var(--space-3)]">{children}</div>
}

function Single<T extends string>({ items, initial, label }: { items: { value: T; label: string }[]; initial: T; label: string }) {
  const [value, setValue] = React.useState<T>(initial)
  return <SegmentedControl items={items} value={value} onValueChange={setValue} label={label} />
}

const SWATCHES = [
  "bg",
  "surface",
  "surface-2",
  "ink",
  "muted",
  "border",
  "border-strong",
  "inverse",
  "on-inverse",
  "accent",
  "on-accent",
  "accent-soft",
  "tile-lilac",
  "tile-mint",
  "tile-peach",
  "tile-sky",
  "tile-lemon",
  "tile-rose",
  "on-tile",
  "success",
  "warning",
  "danger",
  "focus",
]

const TYPE_STYLES = [
  ["bp-display-xl", "35 min"],
  ["bp-display-lg", "64%"],
  ["bp-title-lg", "Today"],
  ["bp-title-md", "Elasticity playground"],
  ["bp-text-lg", "Answers and long reading text."],
  ["bp-text-md", "Default body text."],
  ["bp-text-sm", "Meta lines under titles."],
  ["bp-label-lg", "Start session"],
  ["bp-label-md", "Row titles, small buttons"],
  ["bp-label-sm", "Badges and eyebrows"],
] as const

/* Page ------------------------------------------------------------------------ */

export function StyleguideView() {
  const { theme = "system", resolvedTheme, setTheme } = useTheme()
  // next-themes only knows the theme on the client; render a neutral value on the server.
  const mounted = React.useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  )

  const [seg, setSeg] = React.useState("overview")
  const [confidence, setConfidence] = React.useState<Confidence | null>("unsure")
  const [chip, setChip] = React.useState("all")
  const [revealed, setRevealed] = React.useState(false)
  const [quiz, setQuiz] = React.useState<string | null>("B")
  const [tab, setTab] = React.useState("overview")
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [files, setFiles] = React.useState<string[]>([])
  const [menuCheck, setMenuCheck] = React.useState(true)
  const [menuRadio, setMenuRadio] = React.useState("mix")
  const [model, setModel] = React.useState("claude")

  return (
    <BentoPage className="flex flex-col gap-[var(--space-8)] pt-[var(--space-6)] pb-[var(--space-10)]">
      <header className="flex flex-col gap-[var(--space-4)]">
        <TopBar
          eyebrow="Design system"
          title="Bento Pop styleguide"
          trailing={<BentoAvatar initials="BP" label="Styleguide" size="sm" />}
        />
        <p className="bp-text-md m-0 max-w-prose text-muted-foreground">
          Every Bento component and every restyled primitive in realistic states. Development only: this route
          returns 404 in production. Resolved theme:{" "}
          <strong data-testid="resolved-theme">{mounted ? resolvedTheme : "..."}</strong>.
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
        <nav aria-label="Sections" className="flex flex-wrap gap-[var(--space-2)]">
          {["foundations", "actions", "inputs", "navigation", "containers", "data", "study", "extensions", "primitives"].map((s) => (
            <a key={s} href={`#${s}`} className="bp-label-md inline-flex min-h-11 items-center rounded-pill bg-surface px-4 text-accent-brand">
              {s}
            </a>
          ))}
        </nav>
      </header>

      {/* Foundations */}
      <Section id="foundations" title="Foundations" note="Tokens as custom properties; the swatch label is the token name.">
        <div className="grid grid-cols-2 gap-[var(--space-2)] sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
          {SWATCHES.map((name) => (
            <div key={name} className="flex items-center gap-2 rounded-md bg-surface p-2">
              <span
                className="size-8 shrink-0 rounded-sm border-2 border-border-strong"
                style={{ background: `var(--${name})`, borderColor: "var(--border-strong)" }}
                aria-hidden="true"
              />
              <span className="bp-text-sm min-w-0 break-words">{name}</span>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-[var(--space-3)] rounded-xl bg-surface p-5">
          {TYPE_STYLES.map(([cls, sample]) => (
            <div key={cls} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className={cls}>{sample}</span>
              <code className="bp-text-sm text-muted-foreground">{cls}</code>
            </div>
          ))}
        </div>
        <Row2>
          <Dots />
          <span className="bp-text-sm text-muted-foreground">Dots (lilac, mint, peach)</span>
        </Row2>
      </Section>

      {/* Actions */}
      <Section id="actions" title="Actions" note="Button, IconButton, Chip, SegmentedControl.">
        <Row2>
          <Button>Start session</Button>
          <Button variant="accent">Check answer</Button>
          <Button variant="secondary">Try again</Button>
          <Button variant="outline">Skip</Button>
          <Button variant="ghost">Fix now</Button>
          <Button variant="destructive">Delete course</Button>
          <Button variant="link">Read more</Button>
          <Button size="sm">Small</Button>
          <Button size="sm" variant="secondary">
            <Plus aria-hidden="true" />
            Add material
          </Button>
          <Button disabled>Disabled</Button>
        </Row2>
        <div className="max-w-sm">
          <Button className="w-full">Block button</Button>
        </div>
        <Tile tone="lilac" className="max-w-sm">
          <TileEyebrow>On a pastel tile</TileEyebrow>
          <Button variant="onTile">Next: check yourself</Button>
        </Tile>
        <Row2>
          <IconButton label="Back">
            <ChevronLeft aria-hidden="true" className="size-5" />
          </IconButton>
          <IconButton label="Add" tone="tonal">
            <Plus aria-hidden="true" className="size-5" />
          </IconButton>
          <IconButton label="Play" tone="inverse">
            <Play aria-hidden="true" className="size-5" />
          </IconButton>
          <IconButton label="Close">
            <X aria-hidden="true" className="size-5" />
          </IconButton>
          <Button size="icon" variant="ghost" aria-label="Ghost icon">
            <X aria-hidden="true" />
          </Button>
          <Button size="icon-sm" variant="secondary" aria-label="Small icon">
            <Plus aria-hidden="true" />
          </Button>
          <Button size="icon-xs" variant="outline" aria-label="Extra small icon">
            <Plus aria-hidden="true" />
          </Button>
        </Row2>
        <ChipRow>
          {[
            ["all", "All topics"],
            ["weak", "Weak only"],
            ["due", "Due today"],
            ["new", "New"],
          ].map(([v, l]) => (
            <Chip key={v} pressed={chip === v} onClick={() => setChip(v!)}>
              {l}
            </Chip>
          ))}
          <Chip pressed={false} disabled>
            Disabled
          </Chip>
        </ChipRow>
        <Phone>
          <SegmentedControl
            label="View"
            value={seg}
            onValueChange={setSeg}
            items={[
              { value: "overview", label: "Overview" },
              { value: "topics", label: "Topics" },
              { value: "mistakes", label: "Mistakes" },
            ]}
          />
        </Phone>
      </Section>

      {/* Inputs */}
      <Section id="inputs" title="Inputs" note="TextField (incl. date and time), Toggle, Slider, Dropzone.">
        <Phone>
          <TextField label="Course name" placeholder="e.g. Microeconomics" hint="Shown on your Today screen." />
          <TextField label="Exam date" defaultValue="31.02.2027" error="That date does not exist. Use DD.MM.YYYY." />
          <TextField
            label="Your explanation"
            multiline
            rows={3}
            defaultValue="Price elasticity shows how strongly demand reacts when the price changes."
          />
          <DateField label="Exam date (native)" defaultValue="2027-02-28" />
          <TimeField label="Daily reminder" defaultValue="18:00" hint="We send one reminder at this time." />
          <TextField label="Disabled" disabled defaultValue="Locked" />
        </Phone>
        <Phone className="gap-0">
          <Toggle kind="switch" label="Mix in other courses" defaultChecked />
          <Toggle kind="switch" label="Daily reminder" />
          <Toggle kind="check" label="Include past exams" defaultChecked />
          <Toggle kind="radio" name="fmt" label="Written exam" defaultChecked />
          <Toggle kind="radio" name="fmt" label="Oral exam" />
        </Phone>
        <Phone>
          <Slider label="Study time per week" unit="h" min={1} max={20} defaultValue={6} />
        </Phone>
        <Phone>
          <Dropzone buttonLabel="Choose files" onFiles={(f) => setFiles(f.map((x) => x.name))}>
            Drop slides, scripts, notes, past exams or lecture recordings
          </Dropzone>
          {files.length > 0 && (
            <List>
              {files.map((f) => (
                <Row key={f} title={f} trail={<Badge variant="mint">Uploaded</Badge>} />
              ))}
            </List>
          )}
        </Phone>
      </Section>

      {/* Navigation */}
      <Section id="navigation" title="Navigation" note="TopBar and TabBar.">
        <Phone>
          <TopBar title="Today" />
          <TopBar
            eyebrow="Microeconomics"
            title="Price elasticity"
            back={
              <IconButton label="Back">
                <ChevronLeft aria-hidden="true" className="size-5" />
              </IconButton>
            }
            trailing={<BentoAvatar initials="AK" size="sm" label="Alex K." />}
          />
          <TabBar
            items={[
              { href: "#navigation", label: "Today", current: true },
              { href: "#navigation", label: "Courses" },
              { href: "#navigation", label: "Plan" },
              { href: "#navigation", label: "Insights" },
            ]}
          />
        </Phone>
      </Section>

      {/* Containers */}
      <Section id="containers" title="Containers" note="Tile, List, Sheet, Banner, Toast, EmptyState.">
        <Phone>
          <BentoGrid className="[&]:grid-cols-2">
            <Tile tone="inverse" className="col-span-2">
              <div className="flex items-start justify-between">
                <div>
                  <TileEyebrow>Today&apos;s session</TileEyebrow>
                  <TileValue xl>35 min</TileValue>
                </div>
                <Dots />
              </div>
              <TileMeta>42 reviews · 1 new topic · 3 courses mixed</TileMeta>
            </Tile>
            <Tile tone="peach">
              <TileEyebrow>Microeconomics</TileEyebrow>
              <TileValue>64%</TileValue>
              <TileMeta>ready · 12 days</TileMeta>
            </Tile>
            <Tile tone="mint">
              <TileEyebrow>Statistics II</TileEyebrow>
              <TileValue>31%</TileValue>
              <TileMeta>ready · 48 days</TileMeta>
            </Tile>
            <Tile className="col-span-2">
              <TileEyebrow>Neutral tile</TileEyebrow>
              <TileMeta>Use surface for lists and anything text-heavy.</TileMeta>
            </Tile>
          </BentoGrid>
        </Phone>
        <div className="grid grid-cols-2 gap-[var(--space-2)] sm:grid-cols-4">
          {(["lilac", "mint", "peach", "sky", "lemon", "rose", "inverse", "surface"] as const).map((tone) => (
            <Tile key={tone} tone={tone}>
              <TileEyebrow>{tone}</TileEyebrow>
              <TileTitle>Title</TileTitle>
            </Tile>
          ))}
        </div>
        <Phone>
          <List>
            <Row title="Today · Fri 27" sub="42 reviews · new: Game theory" trail={<RowTrail>35 min</RowTrail>} href="#containers" />
            <Row
              title="Lectures 01–08.pdf"
              sub="212 slides · 118 cards"
              trail={<Badge variant="mint">Mapped</Badge>}
              href="#containers"
            />
            <Row title="Daily reminder" sub="18:00" trail={<Switch aria-label="Daily reminder" defaultChecked />} />
          </List>
        </Phone>
        <Phone>
          <SheetPanel title="End this session?" text="You are 12 items in. Your progress so far is saved and the rest moves to tomorrow.">
            <button type="button" className="bp-btn bp-btn--block">
              Keep going
            </button>
            <button type="button" className="bp-btn bp-btn--block bp-btn--outline">
              End session
            </button>
          </SheetPanel>
          <Button variant="secondary" onClick={() => setSheetOpen(true)}>
            Open the modal sheet
          </Button>
          <BentoSheet
            open={sheetOpen}
            onOpenChange={setSheetOpen}
            title="End this session?"
            text="You are 12 items in. Your progress so far is saved and the rest moves to tomorrow."
          >
            <Button className="w-full" onClick={() => setSheetOpen(false)}>
              Keep going
            </Button>
            <Button className="w-full" variant="outline" onClick={() => setSheetOpen(false)}>
              End session
            </Button>
          </BentoSheet>
        </Phone>
        <Phone>
          <Banner title="Plan rebalanced.">You missed Wednesday, so each day is about 5 minutes longer. Nothing was dropped.</Banner>
          <Banner tone="success" title="Market failure is solid now.">
            It moves to a 9-day interval.
          </Banner>
          <Banner tone="warning" title="You feel surer than you are">
            on Price elasticity. Those cards come back earlier.
          </Banner>
          <Banner tone="danger" title="Upload failed.">
            The file is larger than 200 MB. Split it and try again.
          </Banner>
        </Phone>
        <Row2>
          <Toast actionLabel="Undo">2 cards added</Toast>
          <Button variant="secondary" size="sm" onClick={() => toast("2 cards added", { action: { label: "Undo", onClick: () => {} } })}>
            Fire a live toast
          </Button>
          <Button variant="outline" size="sm" onClick={() => toast.error("Could not save. Try again.")}>
            Fire an error toast
          </Button>
        </Row2>
        <Phone>
          <div className="bp-empty">
            <Dots />
            <h2 className="bp-empty__title">No courses yet</h2>
            <p className="bp-empty__text">Add a course and its exam date. Your study plan builds itself from there.</p>
            <button type="button" className="bp-btn">
              Add a course
            </button>
          </div>
        </Phone>
      </Section>

      {/* Data */}
      <Section id="data" title="Data" note="Badge, ProgressBar, ReadinessRing, StatTile, TopicStatus, WeekBars, PhaseTimeline, Avatar, Skeleton.">
        <Row2>
          <Badge>New unit</Badge>
          <Badge variant="soft">Recall</Badge>
          <Badge variant="mint">Mapped</Badge>
          <Badge variant="lemon">12 days</Badge>
          <Badge variant="rose">Failed</Badge>
          <Badge variant="outline">Outline</Badge>
          <Tile tone="peach" className="flex-row items-center py-3">
            <Badge variant="onTile">On tile</Badge>
          </Tile>
        </Row2>
        <Phone>
          <ProgressBar value={40} label="Session progress" />
          <Tile tone="peach">
            <TileEyebrow>Microeconomics · 64% ready</TileEyebrow>
            <ProgressBar value={64} label="Readiness" onTile />
          </Tile>
        </Phone>
        <Row2>
          <ReadinessRing value={64} />
          <ReadinessRing value={31} />
        </Row2>
        <Phone>
          <StatRow>
            <StatTile value="9" label="topics" />
            <StatTile value="142" label="cards" />
            <StatTile value="64" label="questions" />
            <StatTile value="14 h" label="to study" />
          </StatRow>
        </Phone>
        <Phone>
          <TopicStatus state="solid" showState>
            Supply &amp; demand
          </TopicStatus>
          <TopicStatus state="shaky" showState>
            Market failure
          </TopicStatus>
          <TopicStatus state="weak" showState>
            Price elasticity
          </TopicStatus>
          <TopicStatus state="new" showState>
            Game theory
          </TopicStatus>
          <TopicStatus state="weak" href="#data">
            Linked topic (word is screen-reader only)
          </TopicStatus>
        </Phone>
        <Phone>
          <WeekBars
            values={[30, 38, 0, 45, 34, 0, 0]}
            label="Study time this week: Monday 30, Tuesday 38, Wednesday 0, Thursday 45, Friday 34 minutes"
          />
        </Phone>
        <Phone>
          <PhaseTimeline
            phases={[
              { name: "Learn", meta: "first pass · done", progress: "done" },
              { name: "Consolidate", meta: "spaced, mixed recall", progress: 0.5 },
              { name: "Simulate", meta: "mock exams" },
            ]}
          />
        </Phone>
        <Row2>
          <BentoAvatar initials="AK" />
          <BentoAvatar initials="AK" size="sm" />
          <AvatarGroup>
            <Avatar size="sm">
              <AvatarFallback>AK</AvatarFallback>
            </Avatar>
            <Avatar size="sm">
              <AvatarFallback>MB</AvatarFallback>
            </Avatar>
            <AvatarGroupCount>+3</AvatarGroupCount>
          </AvatarGroup>
        </Row2>
        <Phone>
          <BentoSkeleton variant="tile" />
          <BentoSkeleton width="60%" />
          <BentoSkeleton width="85%" />
        </Phone>
      </Section>

      {/* Study */}
      <Section id="study" title="Study" note="ExamTile, Flashcard, ConfidencePicker, RatingBar, QuizOption, SourcePill, ChatBubble, UnitFrame.">
        <Phone>
          <ExamTile
            course="Microeconomics"
            daysLabel="12 days"
            readiness={64}
            meta="Written exam · 9 Dec · on plan for 82%"
            href="#study"
          />
        </Phone>
        <Phone>
          <ConfidencePicker value={confidence} onChange={setConfidence} />
          <RatingBar intervals={{ again: "10 min", hard: "1 day", good: "4 days", easy: "9 days" }} />
        </Phone>
        <Phone>
          <Flashcard
            tags={["Microeconomics", "Recall"]}
            question="What does a price elasticity of demand of -0.4 tell you?"
            answer={
              revealed
                ? "Demand is inelastic: a 1% price increase lowers quantity demanded by only 0.4%, so total revenue rises."
                : undefined
            }
            source={<SourcePill href="#study">Lecture 4 · slide 12</SourcePill>}
            deeper={<><strong>Go deeper:</strong> Why does revenue rise even though fewer units are sold?</>}
          >
            {!revealed && (
              <Button variant="secondary" size="sm" onClick={() => setRevealed(true)}>
                Show answer
              </Button>
            )}
            {revealed && (
              <Button variant="outline" size="sm" onClick={() => setRevealed(false)}>
                Hide again
              </Button>
            )}
          </Flashcard>
        </Phone>
        <Phone>
          {[
            ["A", "A positive externality", undefined, undefined],
            ["B", "A public good", "selected", "Selected"],
            ["C", "A negative externality", "correct", "Correct"],
            ["D", "A natural monopoly", "wrong", "Your answer"],
          ].map(([l, text, state, word]) => (
            <QuizOption
              key={l}
              letter={l!}
              state={state as "selected" | "correct" | "wrong" | undefined}
              stateLabel={word}
              onClick={() => setQuiz(l!)}
            >
              {text}
            </QuizOption>
          ))}
          <p className="bp-text-sm m-0 text-muted-foreground">Last clicked: {quiz}</p>
        </Phone>
        <Row2>
          <SourcePill href="#study">Lecture 4 · slide 12</SourcePill>
          <SourcePill href="#study">Script ch. 6 · p. 88</SourcePill>
        </Row2>
        <Phone>
          <ChatThread>
            <ChatBubble from="me">Why does revenue rise when demand is inelastic?</ChatBubble>
            <ChatBubble from="ai">
              Because the price goes up by more, in percent, than the quantity goes down. You sell slightly fewer units, each for clearly more.
            </ChatBubble>
            <SourcePill href="#study" className="self-start">
              Lecture 4 · slide 13
            </SourcePill>
            <ChipRow>
              <Chip pressed={false}>Explain simpler</Chip>
              <Chip pressed={false}>Quiz me</Chip>
            </ChipRow>
          </ChatThread>
        </Phone>
        <Phone>
          <UnitFrame
            badge="Interactive unit"
            step="Step 2 of 4"
            title="Elasticity playground"
            text="A café sells coffee. Move the price and watch demand and revenue."
            source={<SourcePill onTile href="#study">Lecture 4 · slides 10–14</SourcePill>}
            action={
              <Button variant="onTile" className="w-full">
                Next: check yourself
              </Button>
            }
          >
            <Slider label="Price per cup: €" min={1} max={10} defaultValue={3} />
            <Meter label="Cups sold" value={80} display="80" />
            <Meter label="Revenue" value={80} display="€240" />
          </UnitFrame>
        </Phone>
      </Section>

      {/* Extensions */}
      <Section
        id="extensions"
        title="Extensions"
        note="Not in the design system: the responsive grid (2, 4 and 6 columns), Table and content Tabs. Resize the window to see the grid."
      >
        <BentoGrid>
          <Tile tone="inverse" span={4}>
            <TileEyebrow>span 4</TileEyebrow>
            <TileValue xl>35 min</TileValue>
            <TileMeta>Two columns on phones, four from 768px, six from 1200px.</TileMeta>
          </Tile>
          <Tile tone="peach" span={2}>
            <TileEyebrow>span 2</TileEyebrow>
            <TileValue>64%</TileValue>
          </Tile>
          <Tile tone="mint" span={2}>
            <TileEyebrow>span 2</TileEyebrow>
            <TileValue>31%</TileValue>
          </Tile>
          <Tile tone="sky" span={1}>
            <TileEyebrow>span 1</TileEyebrow>
          </Tile>
          <Tile tone="lemon" span={1}>
            <TileEyebrow>span 1</TileEyebrow>
          </Tile>
          <Tile tone="lilac" span={3}>
            <TileEyebrow>span 3</TileEyebrow>
            <TileTitle>Degrades to two columns on phones</TileTitle>
          </Tile>
          <GridItem span="full">
            <Tile>
              <TileEyebrow>full</TileEyebrow>
              <TileMeta>Spans every column at every width.</TileMeta>
            </Tile>
          </GridItem>
        </BentoGrid>
        <Table label="Exam schedule">
          <TableHeader>
            <TableRow>
              <TableHead>Course</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Format</TableHead>
              <TableHead data-num>Ready</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>Microeconomics</TableCell>
              <TableCell>9 Dec</TableCell>
              <TableCell>Written exam</TableCell>
              <TableCell data-num>64%</TableCell>
              <TableCell>
                <Badge variant="lemon">12 days</Badge>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell>Statistics II</TableCell>
              <TableCell>24 Jan</TableCell>
              <TableCell>Oral exam</TableCell>
              <TableCell data-num>31%</TableCell>
              <TableCell>
                <Badge variant="soft">48 days</Badge>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
          <TabsList>
            <TabsTab value="overview">Overview</TabsTab>
            <TabsTab value="topics">Topics</TabsTab>
            <TabsTab value="mistakes">Mistakes</TabsTab>
          </TabsList>
          <TabsPanel value="overview">
            <Tile>
              <TileMeta>Overview panel. Arrow keys move between tabs.</TileMeta>
            </Tile>
          </TabsPanel>
          <TabsPanel value="topics">
            <Tile>
              <TileMeta>Topics panel.</TileMeta>
            </Tile>
          </TabsPanel>
          <TabsPanel value="mistakes">
            <Tile>
              <TileMeta>Mistakes panel.</TileMeta>
            </Tile>
          </TabsPanel>
        </Tabs>
        <Single
          label="Density"
          initial="comfortable"
          items={[
            { value: "comfortable", label: "Comfortable" },
            { value: "compact", label: "Compact" },
          ]}
        />
      </Section>

      {/* Restyled shadcn primitives */}
      <Section id="primitives" title="Primitives" note="The restyled components in src/components/ui, with their existing APIs.">
        <h3 className="bp-label-lg m-0">Button sizes and variants</h3>
        <Row2>
          {(["default", "secondary", "outline", "ghost", "destructive", "link", "accent"] as const).map((v) => (
            <Button key={v} variant={v}>
              {v}
            </Button>
          ))}
        </Row2>
        <Row2>
          {(["xs", "sm", "default", "lg"] as const).map((s) => (
            <Button key={s} size={s} variant="secondary">
              {s}
            </Button>
          ))}
          {(["icon-xs", "icon-sm", "icon", "icon-lg"] as const).map((s) => (
            <Button key={s} size={s} variant="outline" aria-label={s}>
              <Plus aria-hidden="true" />
            </Button>
          ))}
        </Row2>

        <h3 className="bp-label-lg m-0">Input, Textarea, Select, InputGroup</h3>
        <Phone>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sg-in">Course name</Label>
            <Input id="sg-in" placeholder="e.g. Microeconomics" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sg-in-err">With an error</Label>
            <Input id="sg-in-err" aria-invalid defaultValue="31.02.2027" />
          </div>
          <Input type="date" aria-label="Date" defaultValue="2027-02-28" />
          <Input type="time" aria-label="Time" defaultValue="18:00" />
          <Input disabled value="Disabled" aria-label="Disabled" readOnly />
          <Textarea aria-label="Notes" placeholder="Longer notes grow with their content" />
          <Select value={model} onValueChange={(v) => setModel(v ?? "claude")}>
            <SelectTrigger className="w-full" aria-label="Model">
              <SelectValue>{model}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>Models</SelectLabel>
                <SelectItem value="claude">claude</SelectItem>
                <SelectItem value="gpt">gpt</SelectItem>
                <SelectItem value="mistral">mistral</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <Select value="claude">
            <SelectTrigger size="sm" className="w-full" aria-label="Small select">
              <SelectValue>claude (sm)</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="claude">claude</SelectItem>
            </SelectContent>
          </Select>
          <InputGroup>
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput placeholder="Search materials" aria-label="Search materials" />
          </InputGroup>
          <InputGroup>
            <InputGroupAddon>
              <InputGroupText>
                <Mail aria-hidden="true" />
              </InputGroupText>
            </InputGroupAddon>
            <InputGroupInput placeholder="name@example.com" aria-label="Email" />
            <InputGroupAddon align="inline-end">
              <InputGroupButton variant="secondary">Send</InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </Phone>

        <h3 className="bp-label-lg m-0">Card</h3>
        <div className="grid gap-[var(--space-3)] sm:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Microeconomics</CardTitle>
              <CardDescription>Written exam on 9 Dec</CardDescription>
              <CardAction>
                <Badge variant="lemon">12 days</Badge>
              </CardAction>
            </CardHeader>
            <CardContent>
              <p className="m-0">64% ready. The plan is on track.</p>
            </CardContent>
            <CardFooter>
              <Button size="sm">Open course</Button>
            </CardFooter>
          </Card>
          <Card size="sm">
            <CardHeader>
              <CardTitle>Small card</CardTitle>
              <CardDescription>Tighter padding.</CardDescription>
            </CardHeader>
          </Card>
        </div>

        <h3 className="bp-label-lg m-0">Checkbox, Switch, Label</h3>
        <Row2>
          <Label>
            <Checkbox defaultChecked /> Include past exams
          </Label>
          <Label>
            <Checkbox /> Unchecked
          </Label>
          <Label>
            <Checkbox disabled /> Disabled
          </Label>
          <Label>
            <Switch defaultChecked /> On
          </Label>
          <Label>
            <Switch /> Off
          </Label>
          <Label>
            <Switch size="sm" defaultChecked /> Small
          </Label>
        </Row2>

        <h3 className="bp-label-lg m-0">Dialog (long content scrolls inside the viewport)</h3>
        <Row2>
          <Dialog>
            <DialogTrigger render={<Button variant="secondary" />}>Open a long dialog</DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete this course?</DialogTitle>
                <DialogDescription>
                  Its decks, quizzes and materials are removed. This cannot be undone.
                </DialogDescription>
              </DialogHeader>
              {Array.from({ length: 24 }, (_, i) => (
                <p key={i} className="m-0">
                  Line {i + 1}: decks, quizzes and materials that belong to this course are removed together with it.
                </p>
              ))}
              <DialogFooter>
                <Button variant="outline">Keep course</Button>
                <Button variant="destructive">Delete course</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Dialog>
            <DialogTrigger render={<Button variant="outline" />}>Open a short dialog</DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Rename course</DialogTitle>
                <DialogDescription>Shown on your Today screen.</DialogDescription>
              </DialogHeader>
              <Input aria-label="Name" defaultValue="Microeconomics" />
              <DialogFooter showCloseButton>
                <Button>Save</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </Row2>

        <h3 className="bp-label-lg m-0">Sheet</h3>
        <Row2>
          {(["bottom", "right", "left", "top"] as const).map((side) => (
            <Sheet key={side}>
              <SheetTrigger render={<Button variant="outline" size="sm" />}>{side}</SheetTrigger>
              <SheetContent side={side}>
                <SheetHeader>
                  <SheetTitle>Add material</SheetTitle>
                  <SheetDescription>Slides, scripts, notes or past exams.</SheetDescription>
                </SheetHeader>
                <SheetFooter>
                  <Button>Choose files</Button>
                </SheetFooter>
              </SheetContent>
            </Sheet>
          ))}
        </Row2>

        <h3 className="bp-label-lg m-0">DropdownMenu, ContextMenu, Tooltip</h3>
        <Row2>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" />}>Open menu</DropdownMenuTrigger>
            <DropdownMenuContent className="w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Course</DropdownMenuLabel>
                <DropdownMenuItem>
                  Rename<DropdownMenuShortcut>R</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem>Duplicate</DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem checked={menuCheck} onCheckedChange={setMenuCheck}>
                Show archived
              </DropdownMenuCheckboxItem>
              <DropdownMenuRadioGroup value={menuRadio} onValueChange={setMenuRadio}>
                <DropdownMenuRadioItem value="mix">Mix courses</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="one">One course</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive">Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <ContextMenu>
            <ContextMenuTrigger className="bp-text-md flex h-24 w-56 items-center justify-center rounded-xl border-2 border-dashed border-input text-muted-foreground">
              Right-click or long-press
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuGroup>
                <ContextMenuGroupLabel>Deck</ContextMenuGroupLabel>
                <ContextMenuItem>Study now</ContextMenuItem>
                <ContextMenuItem>Edit</ContextMenuItem>
              </ContextMenuGroup>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive">Delete</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          <Tooltip>
            <TooltipTrigger render={<Button variant="outline" size="icon" aria-label="Info" />}>
              <Plus aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>Add a card</TooltipContent>
          </Tooltip>
        </Row2>

        <h3 className="bp-label-lg m-0">Command</h3>
        <div className="h-72 max-w-md overflow-hidden rounded-xl shadow-pop">
          <Command>
            <CommandInput placeholder="Search or run a command" />
            <CommandList>
              <CommandEmpty>Nothing found.</CommandEmpty>
              <CommandGroup heading="Actions">
                <CommandItem>
                  New deck<CommandShortcut>N</CommandShortcut>
                </CommandItem>
                <CommandItem>Start session</CommandItem>
                <CommandItem>Open settings</CommandItem>
              </CommandGroup>
              <CommandGroup heading="Courses">
                <CommandItem>Microeconomics</CommandItem>
                <CommandItem>Statistics II</CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </div>

        <h3 className="bp-label-lg m-0">Skeleton, Separator, Avatar, EmptyState</h3>
        <Phone>
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-4 w-3/5" />
          <Separator />
          <Row2>
            <Avatar>
              <AvatarFallback>AK</AvatarFallback>
            </Avatar>
            <Avatar size="sm">
              <AvatarFallback>AK</AvatarFallback>
            </Avatar>
            <Avatar size="lg">
              <AvatarFallback>AK</AvatarFallback>
            </Avatar>
          </Row2>
        </Phone>
        <Phone>
          <UiEmptyState
            icon={Plus}
            title="No decks yet"
            description="Generate cards from your materials and they appear here."
            action={<Button>Generate cards</Button>}
          />
          <UiEmptyState title="Nothing due" description="Come back tomorrow." />
        </Phone>
      </Section>
    </BentoPage>
  )
}
