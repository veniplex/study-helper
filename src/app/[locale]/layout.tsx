import type { Metadata, Viewport } from "next"
import { Bricolage_Grotesque, DM_Sans, Geist_Mono } from "next/font/google"
import { notFound } from "next/navigation"
import { NextIntlClientProvider, hasLocale } from "next-intl"
import { setRequestLocale } from "next-intl/server"
import { routing } from "@/i18n/routing"
import { getAppName } from "@/lib/settings"
import { Providers } from "@/components/providers"
import "../globals.css"

// Self-hosted at build time by next/font: no request to Google at runtime. The CSS
// variables are consumed by the Bento Pop tokens (--font-display / --font-sans).
const bricolage = Bricolage_Grotesque({
  variable: "--font-bricolage",
  subsets: ["latin", "latin-ext"],
  weight: ["500", "700", "800"],
  display: "swap",
})

const dmSans = DM_Sans({
  variable: "--font-dm-sans",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "700"],
  display: "swap",
})

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
})

// Bento Pop `bg` per theme, so the browser chrome matches the page.
export const viewport: Viewport = {
  // Lets the floating TabBar sit above the home indicator (env(safe-area-inset-bottom)).
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F6F3FF" },
    { media: "(prefers-color-scheme: dark)", color: "#121019" },
  ],
}

export async function generateMetadata(): Promise<Metadata> {
  // The branding lives in the database; metadata must never take a page down
  // (the dev-only styleguide, for one, is meant to work without a database).
  const appName = await getAppName().catch(() => "StudyHelper")
  return {
    title: {
      default: appName,
      template: `%s · ${appName}`,
    },
    description: "Open-source study companion: plan, learn and review with AI support.",
  }
}

// The whole app is session- and database-backed — never prerender at build time.
export const dynamic = "force-dynamic"

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) {
    notFound()
  }
  setRequestLocale(locale)

  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${bricolage.variable} ${dmSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <NextIntlClientProvider>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
