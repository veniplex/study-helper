import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * Table in the List look: a neutral tile that scrolls sideways instead of overflowing.
 * The wrapper is a focusable region so the scroll is reachable by keyboard; give it
 * a `label`. Use `data-num` on a cell to right-align a number.
 */
export function Table({
  label,
  className,
  children,
  ...props
}: React.ComponentProps<"table"> & { label: string }) {
  return (
    <div className="bp-tablewrap" role="region" aria-label={label} tabIndex={0}>
      <table className={cn("bp-table", className)} {...props}>
        {children}
      </table>
    </div>
  )
}

export function TableCaption(props: React.ComponentProps<"caption">) {
  return <caption {...props} />
}

export function TableHeader(props: React.ComponentProps<"thead">) {
  return <thead {...props} />
}

export function TableBody(props: React.ComponentProps<"tbody">) {
  return <tbody {...props} />
}

export function TableRow(props: React.ComponentProps<"tr">) {
  return <tr {...props} />
}

export function TableHead({ scope = "col", ...props }: React.ComponentProps<"th">) {
  return <th scope={scope} {...props} />
}

export function TableCell(props: React.ComponentProps<"td">) {
  return <td {...props} />
}
