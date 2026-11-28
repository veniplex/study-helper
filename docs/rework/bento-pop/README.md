# Bento Pop

Bento Pop is the design system for a self-hosted, open-source study app. Screens are built from soft pastel tiles, each holding one idea, with one big number and one clear next step. It ships a light and a dark theme and 33 components as plain CSS classes.

## Using it in code

1. Load the fonts (Bricolage Grotesque 500/700/800 and DM Sans 400/500/700 from Google Fonts; `components/bundle.css` imports them, self-host them for offline installs).
2. Load `tokens.css`, then `components/bundle.css`.
3. Set the theme on the root element: `<html data-theme="light">` or `<html data-theme="dark">`. Follow `prefers-color-scheme` by default and let the user override it.
4. Use the `bp-` classes from the component pages. There is no JavaScript bundle: state such as `aria-pressed`, `aria-selected` and `aria-current` is set by your app, in any framework.

Always use tokens (`var(--surface)`, `var(--space-4)`, `var(--radius-xl)`), never raw values.

## Content

- Short and concrete. Lead with the number or the action: "35 min", "Start session", "Fix now".
- Friendly, never guilt-tripping. A missed day reads "Plan rebalanced", not "You failed your streak".
- Say what the app did and why in one sentence: "Those cards come back earlier."
- Sentence case everywhere. No exclamation marks, no emoji.
- Everything the AI generates names its source with a SourcePill.

## Colour

- `bg` is the page. Neutral tiles sit on `surface`; text is `ink` and `muted`.
- `inverse` marks the single most important thing on a screen: the hero tile, the primary button, the selected tab. It is dark in the light theme and light in the dark theme.
- Pastel tiles (`tile-lilac`, `tile-mint`, `tile-peach`, `tile-sky`, `tile-lemon`, `tile-rose`) carry content, and text on them is always `on-tile`, in both themes. Use at most three pastels per screen.
- Fixed meanings: peach is the nearest exam, lilac is interactive units, mint is good, lemon is caution, rose is wrong or failed, sky is information.
- `accent` is for links, progress fills, checked controls and the focus ring. It is not a tile colour.
- State is never shown by colour alone. Add a word, a shape or an outline (see TopicStatus and QuizOption).

## Type

- `display` (Bricolage Grotesque, weight 800, tight tracking) is for numbers and titles: `display-xl`, `display-lg`, `title-lg`, `title-md`.
- `sans` (DM Sans) is for everything else: `text-lg`, `text-md`, `text-sm`, `label-lg`, `label-md`, `label-sm`.
- One `display-xl` per screen. Body text never goes below 12px.

## Shape and layout

- Tiles use `radius-xl`, controls inside them `radius-md` or `radius-lg`, and everything tappable that is a button, chip or tab is a pill (`radius-pill`).
- Screens are a two-column bento grid with `space-3` gaps and `space-4` side padding. A tile spans one or two columns.
- No borders or shadows on tiles. `shadow-pop` is only for the sheet and the toast.
- Touch targets are at least `tap-min` (44px).

## Icons

Inline stroke SVGs on a 24px grid, 2px stroke, round caps and joins, `currentColor`. No icon set is bundled yet; Lucide matches this style. Icon-only buttons need an `aria-label`. Never use emoji as icons.

## Components

- **Actions:** Button, IconButton, Chip, SegmentedControl
- **Inputs:** TextField, Toggle, Slider, Dropzone
- **Navigation:** TabBar, TopBar
- **Containers:** Tile, List, Sheet, Banner, Toast, EmptyState
- **Data:** Badge, ProgressBar, ReadinessRing, StatTile, TopicStatus, WeekBars, PhaseTimeline, Avatar, Skeleton
- **Study:** ExamTile, Flashcard, ConfidencePicker, RatingBar, QuizOption, SourcePill, ChatBubble, UnitFrame

Each component page lists its classes, parts and rules. The cover and all previews switch with the theme.

## Not included yet

Logo, icon set, illustration, motion, desktop layouts and date or time pickers.
