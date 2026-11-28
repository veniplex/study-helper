"use client"

import * as React from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"

import { cn } from "@/lib/utils"

/**
 * Content tabs: the same look as SegmentedControl (aria-selected is the styling hook) for
 * switching between panels of content. Keyboard handling and ARIA come from Base UI.
 */
function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return <TabsPrimitive.Root className={cn("bp-tabs", className)} {...props} />
}

function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return <TabsPrimitive.List className={cn("bp-seg bp-tabs__list", className)} {...props} />
}

function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return <TabsPrimitive.Tab className={cn("bp-seg__item", className)} {...props} />
}

function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return <TabsPrimitive.Panel className={cn("bp-tabs__panel", className)} {...props} />
}

export { Tabs, TabsList, TabsTab, TabsPanel }
