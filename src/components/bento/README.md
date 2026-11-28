# Bento components

Thin, typed React components over the Bento Pop `bp-` classes (`src/styles/bento-pop.css`,
a verbatim copy of the design system bundle). State is carried by ARIA attributes
(`aria-pressed`, `aria-selected`, `aria-current`), exactly as the design system specifies, so
the CSS is the only source of look. Import from `@/components/bento`.

Only components that use hooks or Base UI are client components (`SegmentedControl`,
`Slider`, `Dropzone`, `Sheet`, `Tabs`); the rest render on the server.

## Coverage

| Design system component | Here                                                               |
| ----------------------- | ------------------------------------------------------------------ |
| Button                  | `Button` re-exported from `ui/` (variants incl. `accent`, `onTile`) |
| IconButton              | `IconButton` (`label` is required, `tone`)                         |
| Chip                    | `Chip` (`pressed`), `ChipRow`                                      |
| SegmentedControl        | `SegmentedControl` (`items`, `value`, `onValueChange`, `label`)    |
| TextField               | `TextField` (`label`, `hint`, `error`, `multiline`, any input type) |
| Toggle                  | `Toggle` (`kind`: `switch`, `check`, `radio`)                      |
| Slider                  | `Slider` (`label`, `unit`, controlled or uncontrolled)             |
| Dropzone                | `Dropzone` (`onFiles`, `accept`, `buttonLabel`)                    |
| TabBar                  | `TabBar` (`items` with `current`, `linkAs`)                        |
| TopBar                  | `TopBar` (`title`, `eyebrow`, `back`, `trailing`)                  |
| Tile                    | `Tile` (`tone`, `span`, `as`/`href`), `TileEyebrow`, `TileValue`, `TileTitle`, `TileMeta`, `Dots` |
| List                    | `List`, `Row` (`title`, `sub`, `trail`, `href`), `RowTrail`        |
| Sheet                   | `Sheet` (modal, from the `ui/` dialog) and `SheetPanel` (static shell) |
| Banner                  | `Banner` (`tone`, `title`)                                         |
| Toast                   | `Toast` (static) and `toast()` from sonner (live, styled by the app-wide Toaster) |
| EmptyState              | `EmptyState` re-exported from `ui/`                                |
| Badge                   | `Badge` re-exported from `ui/` (`soft`, `mint`, `lemon`, `rose`, `onTile`) |
| ProgressBar             | `ProgressBar` (`value`, `label`, `onTile`)                         |
| ReadinessRing           | `ReadinessRing` (`value`)                                          |
| StatTile                | `StatTile`, `StatRow`                                              |
| TopicStatus             | `TopicStatus` (`state`, `showState`); the state word is always present, visually hidden unless `showState` |
| WeekBars                | `WeekBars` (`values` Monday first, `label`)                        |
| PhaseTimeline           | `PhaseTimeline` (`phases` with `progress` and `weight`)            |
| Avatar                  | `Avatar` (`initials`, `size`); the shadcn avatar stays in `ui/`    |
| Skeleton                | `Skeleton` (`variant`: `line`, `tile`); the shadcn one stays in `ui/` |
| ExamTile                | `ExamTile`                                                         |
| Flashcard               | `Flashcard` (`tags`, `question`, `answer`, `source`, `deeper`)     |
| ConfidencePicker        | `ConfidencePicker`                                                 |
| RatingBar               | `RatingBar` (`intervals`, `onRate`)                                |
| QuizOption              | `QuizOption` (`letter`, `state`, `stateLabel`)                     |
| SourcePill              | `SourcePill` (`onTile`)                                            |
| ChatBubble              | `ChatThread`, `ChatBubble` (`from`: `me`, `ai`)                    |
| UnitFrame               | `UnitFrame`, `Meter`                                               |

## Extensions

The design system README lists desktop layouts, tables and date or time inputs as not included.
These are added in the same language (`src/styles/bento-extensions.css`, `bp-` prefix):

- **Responsive grid.** `BentoPage` (max width 1200px, `space-4` side padding) and `BentoGrid`:
  2 columns on phones, 4 from 768px, 6 from 1200px, `space-3` gap. `Tile span={1..6 | "full"}`
  (or `GridItem` for non-tile children) sets the columns; a span larger than the current
  column count is clamped, so `span={3}` becomes 2 on phones and `span={6}` is 2, 4, then 6.
- **Table.** `Table` (needs a `label`), `TableHeader`, `TableBody`, `TableRow`, `TableHead`,
  `TableCell`. A neutral tile that scrolls sideways; `data-num` right-aligns a number cell.
- **Tabs.** `Tabs`, `TabsList`, `TabsTab`, `TabsPanel` over Base UI, styled like
  SegmentedControl (`aria-selected`). Use SegmentedControl for two to four views of one
  screen, Tabs for panels of content.
- **Date and time.** `DateField` and `TimeField` (or `TextField type="date"`): native inputs
  in the TextField box. Values are `YYYY-MM-DD` and `HH:MM`.
- Small additions to the bundle's gaps: disabled states for `bp-input`, `bp-chip` and
  `bp-quiz`, a drag-over state for `bp-drop`, `bp-source--on-tile`, and on-tile label colour
  inside `bp-unit` (the dark theme's near-white `ink` is invisible on the translucent stage).

## Rules to keep

- One inverse tile per screen, at most three pastel tones, text on pastels is always
  `on-tile`; state is never colour alone (word, shape or outline).
- Everything the AI generates carries a `SourcePill`.
- Tokens, never raw values. Tailwind utilities map onto the same tokens (`bg-tile-mint`,
  `text-on-tile`, `bg-inverse`, `text-accent-brand`, `rounded-xl`, `shadow-pop`), see
  `src/app/globals.css`.
- The visual acceptance surface is `/styleguide` (development only).
