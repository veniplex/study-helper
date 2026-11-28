"use client"

import * as React from "react"
import "./globals.css"

/**
 * Last-resort boundary: catches errors thrown by the root layout itself, where
 * no locale has been resolved and no provider is mounted. It replaces the root
 * layout, so it has to bring its own <html>/<body> and styles.
 *
 * next-intl's provider lives inside the layout that just failed, so any
 * translation lookup here would fail too. The few strings are kept here in both
 * languages instead, picked from the browser language (English on the server).
 * Error boundaries are Client Components and cannot export metadata; React's
 * <title> is the supported way to name the tab.
 */
const COPY = {
  en: {
    title: "Something went wrong",
    text: "The app could not start. Trying again usually helps; if it does not, check the server logs.",
    retry: "Try again",
  },
  de: {
    title: "Etwas ist schiefgelaufen",
    text: "Die App konnte nicht starten. Ein neuer Versuch hilft meistens; wenn nicht, sieh in den Server-Logs nach.",
    retry: "Erneut versuchen",
  },
} as const

function subscribeNever() {
  return () => {}
}

function useBrowserSetting() {
  const lang = React.useSyncExternalStore(
    subscribeNever,
    () => (navigator.language.toLowerCase().startsWith("de") ? "de" : "en"),
    () => "en"
  )
  const dark = React.useSyncExternalStore(
    subscribeNever,
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
    () => false
  )
  return { lang: lang as keyof typeof COPY, dark }
}

export default function GlobalError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string }
  unstable_retry: () => void
}) {
  const { lang, dark } = useBrowserSetting()
  const copy = COPY[lang]

  return (
    <html
      lang={lang}
      data-theme={dark ? "dark" : "light"}
      className={dark ? "dark h-full" : "h-full"}
    >
      <body className="flex min-h-full items-center justify-center p-4">
        <title>{copy.title}</title>
        <main className="bp-tile w-full max-w-md gap-3">
          <h1 className="bp-tile__title m-0">{copy.title}</h1>
          <p className="bp-tile__meta m-0">{copy.text}</p>
          <div className="mt-2 flex">
            <button type="button" onClick={() => unstable_retry()} className="bp-btn">
              {copy.retry}
            </button>
          </div>
          {error.digest && <p className="bp-tile__meta m-0 font-mono">{error.digest}</p>}
        </main>
      </body>
    </html>
  )
}
