"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Check, X } from "lucide-react"
import { Chip, IconButton } from "@/components/bento"
import type { BlockOfType } from "@/lib/luf"
import { usePlayer } from "../context"
import { StateMark } from "../primitives"
import { ClosedShell, type EditorProps } from "./shell"

type MatchLike = Pick<BlockOfType<"match">, "left" | "right" | "pairs">

/**
 * Two Chip columns, select then place: pick one item on either side, then its partner on the other.
 * There is no drag in this block, so the select-then-place flow is the whole interaction. Right
 * items can outnumber the left ones (distractors); a right item is used once.
 */
export function MatchEditor({ block, value = {}, onChange, locked, parts, reveal }: EditorProps<MatchLike, Record<string, string>>) {
  const t = useTranslations("luf")
  const { announce } = usePlayer()
  const [pickLeft, setPickLeft] = React.useState<string | null>(null)
  const [pickRight, setPickRight] = React.useState<string | null>(null)
  const leftText = (id: string) => block.left.find((l) => l.id === id)?.text ?? id
  const rightText = (id: string) => block.right.find((r) => r.id === id)?.text ?? id
  const partnerOfRight = (rid: string) => Object.keys(value).find((l) => value[l] === rid)
  const keyOf = (lid: string) => block.pairs.find((p) => p.left === lid)?.right

  const place = (lid: string, rid: string) => {
    const next: Record<string, string> = {}
    for (const [l, r] of Object.entries(value)) if (r !== rid && l !== lid) next[l] = r
    next[lid] = rid
    onChange(next)
    announce(t("match.paired", { left: leftText(lid), right: rightText(rid) }))
    setPickRight(null)
    setPickLeft(null)
  }
  const clear = (lid: string) => {
    const next = { ...value }
    delete next[lid]
    onChange(next)
    announce(t("match.unpaired", { left: leftText(lid) }))
  }
  const clickLeft = (lid: string) => {
    if (locked) return
    if (pickRight) place(lid, pickRight)
    else setPickLeft(pickLeft === lid ? null : lid)
  }
  const clickRight = (rid: string) => {
    if (locked) return
    if (pickLeft) place(pickLeft, rid)
    else setPickRight(pickRight === rid ? null : rid)
  }

  return (
    <div className="luf-match">
      <ul className="luf-match__col" aria-label={t("match.left")}>
        {block.left.map((l) => {
          const partner = value[l.id]
          const ok = parts?.[l.id]
          return (
            <li key={l.id} className="luf-match__row" data-verdict={parts ? (ok ? "correct" : "wrong") : undefined}>
              <Chip pressed={pickLeft === l.id} aria-disabled={locked || undefined} onClick={() => clickLeft(l.id)}>
                {l.text}
                {partner !== undefined && (
                  <>
                    <span className="sr-only">{t("match.pairedWith")}</span>
                    <span aria-hidden="true">{" → "}</span>
                    <span className="luf-match__partner">{rightText(partner)}</span>
                  </>
                )}
              </Chip>
              {partner !== undefined && !locked && (
                <IconButton label={t("match.unpair", { left: l.text })} onClick={() => clear(l.id)}>
                  <X aria-hidden="true" width={18} height={18} strokeWidth={2} />
                </IconButton>
              )}
              {parts && <StateMark verdict={ok ? "correct" : "wrong"} />}
              {parts && reveal && !ok && keyOf(l.id) && <span className="luf-match__key">{t("match.partnerIs", { right: rightText(keyOf(l.id) as string) })}</span>}
            </li>
          )
        })}
      </ul>
      <ul className="luf-match__col" aria-label={t("match.right")}>
        {block.right.map((r) => {
          const used = partnerOfRight(r.id)
          return (
            <li key={r.id} className="luf-match__row">
              <Chip pressed={pickRight === r.id} aria-disabled={locked || undefined} onClick={() => clickRight(r.id)}>
                {r.text}
                {used !== undefined && (
                  <>
                    <Check aria-hidden="true" width={14} height={14} strokeWidth={3} />
                    <span className="sr-only">{t("match.usedWith", { left: leftText(used) })}</span>
                  </>
                )}
              </Chip>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function MatchBlock({ block }: { block: BlockOfType<"match"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <MatchEditor
          block={block}
          value={info.answer as Record<string, string> | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}
