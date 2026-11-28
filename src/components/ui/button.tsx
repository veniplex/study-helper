import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// Bento Pop: pill buttons, 54px by default, 44px for `sm`. Icon-only sizes keep a
// 44px touch target on coarse pointers (tap-target grows the hit area, not the look).
// Focus is the global 3px outline from globals.css.
const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 items-center justify-center gap-2 rounded-pill border-2 border-transparent bg-clip-padding text-base font-bold whitespace-nowrap transition-colors select-none active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:opacity-90",
        accent: "bg-accent-brand text-on-accent hover:opacity-90",
        secondary:
          "bg-secondary text-secondary-foreground hover:opacity-80 aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        outline:
          "border-input bg-transparent text-foreground hover:bg-accent aria-expanded:bg-accent",
        ghost: "text-accent-brand hover:bg-accent aria-expanded:bg-accent",
        destructive: "bg-destructive text-on-accent hover:opacity-90",
        link: "text-accent-brand underline underline-offset-4 hover:opacity-80",
        onTile: "bg-on-tile text-white hover:opacity-90",
      },
      size: {
        default:
          "h-13.5 px-6 has-data-[icon=inline-end]:pr-5 has-data-[icon=inline-start]:pl-5",
        xs: "tap-target h-8 gap-1 px-3 text-xs [&_svg:not([class*='size-'])]:size-4",
        sm: "h-11 px-4 text-sm has-data-[icon=inline-end]:pr-3.5 has-data-[icon=inline-start]:pl-3.5",
        lg: "h-13.5 px-6 has-data-[icon=inline-end]:pr-5 has-data-[icon=inline-start]:pl-5",
        icon: "size-11 p-0",
        "icon-xs": "tap-target size-8 p-0 [&_svg:not([class*='size-'])]:size-4",
        "icon-sm": "tap-target size-9 p-0",
        "icon-lg": "size-13.5 p-0",
      },
    },
    compoundVariants: [
      // Ghost icon buttons are neutral chrome (close, menu), not violet links.
      {
        variant: "ghost",
        size: ["icon", "icon-xs", "icon-sm", "icon-lg"],
        class: "text-foreground",
      },
      // Links sit inside running text: no fixed height, no padding.
      { variant: "link", class: "h-auto rounded-sm px-0 py-0" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
