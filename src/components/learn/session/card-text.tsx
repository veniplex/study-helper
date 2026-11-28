"use client"

import * as React from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import rehypeKatex from "rehype-katex"
import "katex/dist/katex.min.css"

/**
 * Card text as real, readable DOM. Inherits the card's type (the shared Markdown component
 * forces text-sm, which is wrong inside a Flashcard); no raw HTML.
 */
export const CardText = React.memo(function CardText({ children }: { children: string }) {
  return (
    <div className="bp-card-md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>
        {children}
      </ReactMarkdown>
    </div>
  )
})

/** Plain text of a Markdown card for the live region that announces the answer. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " code ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/[*_`#>~$]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

/** Cards with a lot of text use a smaller question size so they fit a phone. */
export function isLong(markdown: string): boolean {
  return markdown.length > 140 || markdown.split("\n").length > 3
}
