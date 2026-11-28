import {
  Atom,
  Binary,
  BookMarked,
  BookOpen,
  Bot,
  Brain,
  Briefcase,
  Building2,
  Calculator,
  Camera,
  ChartBar,
  CircuitBoard,
  Cloud,
  Code,
  Coins,
  Cpu,
  Database,
  Dna,
  Film,
  FlaskConical,
  FunctionSquare,
  Gavel,
  Globe,
  GraduationCap,
  HeartPulse,
  Landmark,
  Languages,
  Leaf,
  Lightbulb,
  Lock,
  Megaphone,
  Microscope,
  Mountain,
  Music,
  Network,
  Newspaper,
  Palette,
  PenTool,
  Rocket,
  Scale,
  Shield,
  Sigma,
  TrendingUp,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react"

/** Curated icons a user can pick for a module. Keys are stored in module.icon. */
export const MODULE_ICONS: Record<string, LucideIcon> = {
  book: BookOpen,
  bookmarked: BookMarked,
  calculator: Calculator,
  sigma: Sigma,
  function: FunctionSquare,
  flask: FlaskConical,
  atom: Atom,
  dna: Dna,
  microscope: Microscope,
  heart: HeartPulse,
  leaf: Leaf,
  mountain: Mountain,
  globe: Globe,
  code: Code,
  binary: Binary,
  cpu: Cpu,
  circuit: CircuitBoard,
  database: Database,
  network: Network,
  cloud: Cloud,
  bot: Bot,
  lock: Lock,
  shield: Shield,
  brain: Brain,
  lightbulb: Lightbulb,
  chart: ChartBar,
  trending: TrendingUp,
  coins: Coins,
  briefcase: Briefcase,
  building: Building2,
  landmark: Landmark,
  scale: Scale,
  gavel: Gavel,
  users: Users,
  languages: Languages,
  pen: PenTool,
  palette: Palette,
  music: Music,
  camera: Camera,
  film: Film,
  newspaper: Newspaper,
  megaphone: Megaphone,
  rocket: Rocket,
  wrench: Wrench,
  graduation: GraduationCap,
}

export const MODULE_ICON_KEYS = Object.keys(MODULE_ICONS)

/** Returns the icon component for a stored key, defaulting to BookOpen. */
export function getModuleIcon(key?: string | null): LucideIcon {
  return (key && MODULE_ICONS[key]) || BookOpen
}

/**
 * Module identity. The design system allows at most three pastels per screen with
 * fixed meanings, so a module is no longer coloured: it is an icon on a neutral disc
 * plus, where it helps, the first letter of its name. The `color` column keeps whatever
 * the user once picked (nothing is migrated); every key, known or not, maps to the same
 * neutral treatment, so old data renders without a branch.
 */
export type ModuleColorClasses = {
  /** Small solid dot / accent. */
  dot: string
  /** Neutral chip background + text. */
  chip: string
  /** Icon foreground colour. */
  text: string
  /** Soft icon container background. */
  soft: string
}

/** The colour keys earlier versions stored in module.color. Kept so old values stay valid. */
export const MODULE_COLOR_KEYS = [
  "slate",
  "gray",
  "zinc",
  "stone",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const

export type ModuleColorKey = (typeof MODULE_COLOR_KEYS)[number]

const NEUTRAL: ModuleColorClasses = {
  dot: "bg-muted-foreground",
  chip: "bg-muted text-ink",
  text: "text-ink",
  soft: "bg-muted",
}

/** True for a key an earlier version could have stored. */
export function isModuleColorKey(key?: string | null): key is ModuleColorKey {
  return key != null && (MODULE_COLOR_KEYS as readonly string[]).includes(key)
}

/** Neutral class set for any stored colour key (known, unknown or null): same result. */
export function getModuleColorClasses(key?: string | null): ModuleColorClasses {
  void key
  return NEUTRAL
}

/** First letter of a module's name, upper case; "" for an empty name. */
export function moduleInitial(name?: string | null): string {
  const first = Array.from((name ?? "").trim())[0]
  return first ? first.toLocaleUpperCase() : ""
}
