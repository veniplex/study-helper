"use client"

import { ThemeProvider } from "next-themes"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Toaster } from "@/components/ui/sonner"
import { OfflineSync } from "@/components/offline-sync"
import { SwRegister } from "@/components/sw-register"

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    // data-theme drives the Bento Pop tokens; the dark class keeps Tailwind's dark: variant working.
    <ThemeProvider
      attribute={["data-theme", "class"]}
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      <TooltipProvider>{children}</TooltipProvider>
      <OfflineSync />
      <SwRegister />
      <Toaster />
    </ThemeProvider>
  )
}
