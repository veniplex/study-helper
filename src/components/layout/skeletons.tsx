import { useTranslations } from "next-intl"
import { BentoGrid, GridItem, Skeleton } from "@/components/bento"

type Variant = "grid" | "list" | "detail" | "focus"

/**
 * Bento placeholders for the section `loading.tsx` files: flat tiles and lines, no
 * shimmer. Rendered inside the shell, so the TopBar and navigation are already there.
 */
export function PageSkeleton({ variant = "grid" }: { variant?: Variant }) {
  const t = useTranslations("common")
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only">{t("loading")}</span>
      {variant === "grid" && (
        <BentoGrid>
          <GridItem span={4}>
            <Skeleton variant="tile" />
          </GridItem>
          <GridItem span={2}>
            <Skeleton variant="tile" />
          </GridItem>
          <GridItem span={2}>
            <Skeleton variant="tile" />
          </GridItem>
          <GridItem span={2}>
            <Skeleton variant="tile" />
          </GridItem>
          <GridItem span={2}>
            <Skeleton variant="tile" />
          </GridItem>
        </BentoGrid>
      )}
      {variant === "list" && (
        <>
          <Skeleton width="40%" />
          <Skeleton className="h-14! rounded-[var(--radius-xl)]!" />
          <Skeleton className="h-14! rounded-[var(--radius-xl)]!" />
          <Skeleton className="h-14! rounded-[var(--radius-xl)]!" />
          <Skeleton className="h-14! rounded-[var(--radius-xl)]!" />
        </>
      )}
      {variant === "detail" && (
        <>
          <Skeleton className="h-[60px]! rounded-[var(--radius-pill)]!" />
          <BentoGrid>
            <GridItem span={3}>
              <Skeleton variant="tile" />
            </GridItem>
            <GridItem span={3}>
              <Skeleton variant="tile" />
            </GridItem>
          </BentoGrid>
        </>
      )}
      {variant === "focus" && (
        <>
          <Skeleton width="30%" />
          <Skeleton variant="tile" className="h-64!" />
        </>
      )}
    </div>
  )
}
