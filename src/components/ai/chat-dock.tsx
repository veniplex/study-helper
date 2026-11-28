"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { MessageCircle } from "lucide-react"
import { useTranslations } from "next-intl"
import { usePathname } from "@/i18n/navigation"
import { CHAT_OPEN_EVENT, LAST_CHAT_KEY } from "@/components/ai/chat-events"
import { IconButton } from "@/components/bento"
import { useMediaQuery } from "@/components/layout/use-media-query"
import type { ModuleOption } from "@/components/learn/module-select"

// The conversation panel drags in the AI SDK, react-markdown and katex. Load it
// on demand (client-only) so none of that lands in the shared layout bundle —
// it is fetched the first time the dock actually opens (F1).
const ConversationPanel = dynamic(
  () => import("@/components/ai/conversation-panel").then((m) => m.ConversationPanel),
  { ssr: false }
)

export { CHAT_OPEN_EVENT }

/** The dock only exists from 1200px; below that the Ask tab replaces it. */
const WIDE = "(min-width: 1200px)"

type DockState = {
  open: boolean
  setOpen: (open: boolean) => void
  targetId: string | null
  setTargetId: (id: string | null) => void
}

const DockCtx = React.createContext<DockState | null>(null)

/** Holds the open state so the TopBar toggle and the right-hand panel share it. */
export function ChatDockProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false)
  const [targetId, setTargetId] = React.useState<string | null>(null)
  const value = React.useMemo(() => ({ open, setOpen, targetId, setTargetId }), [open, targetId])
  return <DockCtx.Provider value={value}>{children}</DockCtx.Provider>
}

function useDock(): DockState {
  const ctx = React.useContext(DockCtx)
  if (!ctx) throw new Error("ChatDockProvider is missing")
  return ctx
}

/** Whether the dock panel is open (and visible: wide screen, not the fullscreen chat). */
export function useChatDockOpen(): boolean {
  const { open } = useDock()
  const pathname = usePathname()
  const wide = useMediaQuery(WIDE)
  return open && wide && !pathname.startsWith("/ai/")
}

/** TopBar button that toggles the right-hand chat panel. Visible from 1200px only. */
export function ChatDockToggle() {
  const t = useTranslations("ai")
  const { open, setOpen } = useDock()
  const pathname = usePathname()
  const wide = useMediaQuery(WIDE)
  if (!wide || pathname.startsWith("/ai")) return null
  return (
    <IconButton
      label={t("quickChat")}
      tone={open ? "inverse" : "surface"}
      aria-pressed={open}
      onClick={() => setOpen(!open)}
    >
      <MessageCircle className="size-5" aria-hidden="true" />
    </IconButton>
  )
}

/** Right-hand chat panel (conversation UI lives in ConversationPanel). */
export function ChatDock({
  models,
  initialModel,
  modules,
}: {
  models: { ref: string; label: string }[]
  initialModel: string | null
  modules: ModuleOption[]
}) {
  const t = useTranslations("ai")
  const pathname = usePathname()
  const wide = useMediaQuery(WIDE)
  const isFullscreenChat = pathname.startsWith("/ai/")
  const { open, setOpen, targetId, setTargetId } = useDock()

  // The fullscreen page's minimize button asks the dock to open.
  React.useEffect(() => {
    const handler = (e: Event) => {
      const id = (e as CustomEvent<{ conversationId?: string }>).detail?.conversationId
      setTargetId(id ?? null)
      setOpen(true)
    }
    window.addEventListener(CHAT_OPEN_EVENT, handler)
    return () => window.removeEventListener(CHAT_OPEN_EVENT, handler)
  }, [setOpen, setTargetId])

  // Leaving the fullscreen chat (navigation elsewhere) shrinks it back into
  // the dock so the conversation is not lost.
  const prevPathRef = React.useRef(pathname)
  React.useEffect(() => {
    const prev = prevPathRef.current
    prevPathRef.current = pathname
    if (prev.startsWith("/ai/") && !pathname.startsWith("/ai/")) {
      setTargetId(window.localStorage.getItem(LAST_CHAT_KEY))
      setOpen(true)
    }
  }, [pathname, setOpen, setTargetId])

  if (models.length === 0 || !wide || !open || isFullscreenChat) return null
  const model = initialModel ?? models[0]?.ref ?? null

  return (
    <aside aria-label={t("quickChat")} className="bp-chatpanel print:hidden">
      <div className="bp-chatpanel__inner">
        <ConversationPanel
          variant="dock"
          model={model}
          modules={modules}
          targetConversationId={targetId}
          onClose={() => setOpen(false)}
        />
      </div>
    </aside>
  )
}
