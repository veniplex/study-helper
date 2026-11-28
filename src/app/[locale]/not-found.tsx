import { getTranslations } from "next-intl/server"
import { Link } from "@/i18n/navigation"
import { BentoGrid, Tile, TileEyebrow, TileMeta } from "@/components/bento"
import { buttonVariants } from "@/components/ui/button"

/**
 * Localized 404 for everything under a locale segment — reached both by unknown
 * URLs and by the `notFound()` calls the pages make when a record doesn't exist
 * or isn't the user's. Without this, a mistyped module id showed the bare
 * framework 404 with no way back into the app.
 */
export default async function NotFound() {
  const t = await getTranslations("errorPages.notFound")

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8 md:px-0">
      <BentoGrid>
        <Tile span="full" className="gap-3">
          <TileEyebrow>404</TileEyebrow>
          <h1 className="bp-tile__title m-0">{t("title")}</h1>
          <TileMeta>{t("description")}</TileMeta>
          <div className="mt-2 flex">
            <Link href="/" className={buttonVariants()}>
              {t("backHome")}
            </Link>
          </div>
        </Tile>
      </BentoGrid>
    </div>
  )
}
