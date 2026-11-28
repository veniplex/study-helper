import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// Bento Pop Badge: 26px pill. The word carries the meaning, the colour only supports it.
// default = inverse, secondary/soft = accent-soft, mint|lemon|rose = pastel, onTile = dark on pastel.
const badgeVariants = cva(
  "group/badge inline-flex h-6.5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-pill border-2 border-transparent px-3 text-xs font-bold whitespace-nowrap transition-colors has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 aria-invalid:border-destructive [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:opacity-90",
        secondary: "bg-secondary text-secondary-foreground [a]:hover:opacity-80",
        soft: "bg-secondary text-secondary-foreground [a]:hover:opacity-80",
        mint: "bg-tile-mint text-on-tile",
        lemon: "bg-tile-lemon text-on-tile",
        rose: "bg-tile-rose text-on-tile",
        onTile: "bg-on-tile text-white",
        destructive: "bg-tile-rose text-on-tile [a]:hover:opacity-90",
        outline: "border-input text-foreground [a]:hover:bg-accent",
        ghost: "text-foreground hover:bg-accent",
        link: "text-accent-brand underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  })
}

export { Badge, badgeVariants }
