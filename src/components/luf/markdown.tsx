"use client"

import * as React from "react"
import ReactMarkdown, { type Components, type Options } from "react-markdown"
import remarkMath from "remark-math"
import rehypeKatex from "rehype-katex"
import "katex/dist/katex.min.css"
import { cn } from "@/lib/utils"
import { usePlayer } from "./context"

/**
 * The Markdown subset of LUF 5.2: bold, italic, lists, inline code, links to sources and LaTeX.
 * No raw HTML (react-markdown does not render it without rehype-raw), no images, headings,
 * tables or blockquotes (their elements are unwrapped), and no external links: a link is only
 * honoured as `[text](source:chunk_id)`, resolved through the caller's `resolveSource`.
 */
const DISALLOWED = [
  "h1", "h2", "h3", "h4", "h5", "h6", "img", "pre", "blockquote", "hr",
  "table", "thead", "tbody", "tr", "td", "th", "input", "script", "style", "iframe",
]

const KATEX = { throwOnError: false, strict: "ignore", trust: false } as const

const SOURCE_PREFIX = "source:"

const urlTransform: NonNullable<Options["urlTransform"]> = (url) => (url.startsWith(SOURCE_PREFIX) ? url : "")

function SourceLink({ href, children }: { href: string; children: React.ReactNode }) {
  const { resolveSource } = usePlayer()
  const chunk = href.slice(SOURCE_PREFIX.length)
  const target = chunk ? resolveSource({ chunk_id: chunk }) : undefined
  if (!target) return <span className="luf-md__source">{children}</span>
  return (
    <a href={target} className="luf-md__link">
      {children}
    </a>
  )
}

const baseComponents: Components = {
  a: ({ href, children }) =>
    typeof href === "string" && href.startsWith(SOURCE_PREFIX) ? <SourceLink href={href}>{children}</SourceLink> : <span>{children}</span>,
  code: ({ children }) => <code className="luf-md__code">{children}</code>,
}

const inlineComponents: Components = {
  ...baseComponents,
  p: ({ children }) => <span>{children}</span>,
  ul: ({ children }) => <span>{children}</span>,
  ol: ({ children }) => <span>{children}</span>,
  li: ({ children }) => <span> {children} </span>,
}

export const LufMarkdown = React.memo(function LufMarkdown({
  children,
  inline = false,
  className,
}: {
  children: string
  /** Render without block elements, for prompts and banners. */
  inline?: boolean
  className?: string
}) {
  const { latex } = usePlayer()
  const remarkPlugins = React.useMemo<NonNullable<Options["remarkPlugins"]>>(() => (latex ? [remarkMath] : []), [latex])
  const rehypePlugins = React.useMemo<NonNullable<Options["rehypePlugins"]>>(() => (latex ? [[rehypeKatex, KATEX]] : []), [latex])
  const Tag = inline ? "span" : "div"
  return (
    <Tag className={cn("luf-md", inline && "luf-md--inline", className)}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        disallowedElements={DISALLOWED}
        unwrapDisallowed
        urlTransform={urlTransform}
        components={inline ? inlineComponents : baseComponents}
      >
        {children}
      </ReactMarkdown>
    </Tag>
  )
})
