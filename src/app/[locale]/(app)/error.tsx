"use client"

import { useTranslations } from "next-intl"
import { BentoGrid, Tile, TileEyebrow, TileMeta, TileTitle } from "@/components/bento"
import { PageHeader } from "@/components/layout/page-header"
import { Button, buttonVariants } from "@/components/ui/button"
import { Link } from "@/i18n/navigation"

/**
 * Error boundary for the signed-in app. Every route here is database-backed and
 * `force-dynamic`, so a momentary DB or network failure used to drop the user on
 * the unstyled, unlocalized framework error page with no way back.
 *
 * `unstable_retry` (Next 16.2+) re-fetches and re-renders the boundary's
 * children, which is what this case needs — `reset()` alone would only re-render
 * the same failed data.
 */
export default function AppError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string }
  unstable_retry: () => void
}) {
  // Not under "errors" — that namespace is reserved for the ActionErrorCode
  // union and a test asserts it holds nothing else.
  const t = useTranslations("errorPages.boundary")

  return (
    <BentoGrid>
      <PageHeader title={t("title")} />
      <Tile span="full" className="gap-3">
        <TileEyebrow>{t("eyebrow")}</TileEyebrow>
        <TileTitle>{t("title")}</TileTitle>
        <TileMeta>{t("description")}</TileMeta>
        <div className="mt-2 flex flex-wrap gap-3">
          <Button onClick={() => unstable_retry()}>{t("retry")}</Button>
          <Link href="/" className={buttonVariants({ variant: "outline" })}>
            {t("backHome")}
          </Link>
        </div>
        {/* The digest is the only thing tying this screen to a server log
            line — production errors carry no message on purpose. */}
        {error.digest && <TileMeta className="font-mono">{error.digest}</TileMeta>}
      </Tile>
    </BentoGrid>
  )
}
