import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/ai/usage", () => ({ logUsage: vi.fn(async () => undefined) }))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("@/lib/llm/tiers", () => ({ resolveTierModel: vi.fn(), inSmallModelMode: vi.fn(async () => false) }))
vi.mock("@/lib/llm/budget", () => ({ checkBudgets: vi.fn(async () => null), noteJobUsage: vi.fn() }))
vi.mock("@/lib/llm/provider", () => ({
  callText: vi.fn(),
  callStructured: vi.fn(),
  callEmbed: vi.fn(),
  traitsForRef: vi.fn(),
  hasTranscriber: vi.fn(async () => false),
  hasSpeaker: vi.fn(async () => false),
  embeddingRef: vi.fn(async () => null),
  resolveTranscriber: vi.fn(async () => null),
  resolveSpeaker: vi.fn(async () => null),
}))

import { answerFromKey } from "@/lib/items/golden/answers"
import { createItemsFakeModel } from "@/lib/items/golden/fake-model"
import { GOLDEN_UNITS, isClosedBlock, isScored, validateUnitFull, walkBlocks, type ClosedBlock, type LufUnit } from "@/lib/luf"
import { checkBudgets } from "@/lib/llm/budget"
import { createLruCache, setLlmCacheStore } from "@/lib/llm/cache"
import * as provider from "@/lib/llm/provider"
import { resolveTierModel } from "@/lib/llm/tiers"
import { ITEM_BLOCK_TYPES } from "@/lib/items/forms"
import { CLOSED_BLOCK_TYPES } from "@/lib/luf"
import {
  ANSWER_SHAPES,
  answerAgrees,
  BlindSolveBudgetError,
  createBlindSolveCheck,
  gatewayBlindSolver,
  learnerView,
  verdictIssue,
  type BlindSolveItem,
  type BlindSolver,
} from "./blind-solve"

const callStructured = vi.mocked(provider.callStructured)
const callText = vi.mocked(provider.callText)
const ctx = { userId: "u1", moduleId: "m1", jobId: "j1" }
const chunk = { id: "c1", text: "Some excerpt of the material.", locator: "slide 1" }

/** Every scored closed block of the eight golden units: all closed block types of the catalogue in real shapes. */
const goldenBlocks: { id: string; block: ClosedBlock; unit: string }[] = GOLDEN_UNITS.flatMap(({ name, unit }) =>
  walkBlocks(unit)
    .filter((l) => !l.nested && isClosedBlock(l.block) && isScored(l.block))
    .map((l) => ({ id: `${name}:${l.block.id}`, block: l.block as ClosedBlock, unit: name }))
)

function wire(fake: ReturnType<typeof createItemsFakeModel>) {
  callStructured.mockImplementation(async (call) => fake.respond(call))
  callText.mockImplementation(async (call) => fake.respond(call))
}

beforeEach(() => {
  vi.clearAllMocks()
  setLlmCacheStore(createLruCache())
  vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:big", source: "tier" })
  vi.mocked(checkBudgets).mockResolvedValue(null)
  vi.mocked(provider.traitsForRef).mockResolvedValue({ jsonSchema: true, vision: false, contextTokens: 128_000 })
})

describe("what the learner sees", () => {
  it("the prompt knows an answer shape for every closed form it can solve, item forms included", () => {
    for (const t of CLOSED_BLOCK_TYPES.filter((x) => x !== "label")) expect(ANSWER_SHAPES[t], t).toBeTruthy()
    for (const t of ITEM_BLOCK_TYPES.filter((x) => (CLOSED_BLOCK_TYPES as readonly string[]).includes(x))) expect(ANSWER_SHAPES[t], t).toBeTruthy()
  })

  it("the golden units cover every closed block type", () => {
    const types = new Set(goldenBlocks.map((b) => b.block.type))
    for (const t of ["choice", "true_false", "cloze", "numeric", "order", "match", "categorize", "label", "table_fill", "highlight", "timeline", "stepper"]) {
      expect(types.has(t as never), t).toBe(true)
    }
  })

  it("never contains the key, and never lists order-like items in the correct order", () => {
    for (const { block, id } of goldenBlocks) {
      const view = learnerView(block)
      if (!view) continue
      const json = JSON.stringify(view)
      for (const leak of ['"correct":', '"correct_order":', '"pairs":', '"accept":', '"bucket":', '"answer":', '"answer_expr":', '"dates":', '"targets":', '"tolerance":']) {
        expect(json, `${id} leaks ${leak}`).not.toContain(leak)
      }
      if (block.type === "order" || block.type === "timeline") {
        const listed = (view.items ?? view.events) as { id: string }[]
        expect(listed.map((x) => x.id), id).not.toEqual(block.correct_order)
      }
    }
  })

  it("a numeric key over unit variables cannot be solved blind", () => {
    const gas = goldenBlocks.find((b) => b.id === "gas-law:b9")!
    expect(learnerView(gas.block)).toBeNull()
  })

  it("a label block cannot be solved without its figure", () => {
    const label = goldenBlocks.find((b) => b.block.type === "label")!
    expect(learnerView(label.block)).toBeNull()
  })

  it("shuffles the same way every time", () => {
    const order = goldenBlocks.find((b) => b.block.type === "order")!.block
    expect(JSON.stringify(learnerView(order))).toBe(JSON.stringify(learnerView(order)))
  })
})

describe("answerAgrees: comparison through scoreBlock", () => {
  it("full marks agree, partial or wrong answers do not, a broken block does not throw", () => {
    for (const { block, id } of goldenBlocks.filter((b) => learnerView(b.block) !== null)) {
      expect(answerAgrees(block, answerFromKey(block)).agrees, id).toBe(true)
    }
    const choice = goldenBlocks.find((b) => b.block.type === "choice")!.block
    expect(answerAgrees(choice, []).agrees).toBe(false)
    expect(answerAgrees(choice, "nonsense").agrees).toBe(false)
    const numeric = { type: "numeric", id: "n", prompt: "n", answer_expr: "x +", scored: true } as unknown as ClosedBlock
    expect(answerAgrees(numeric, 1).agrees).toBe(false)
  })
})

describe("the gateway solver on every closed block type", () => {
  const solve = (fake: ReturnType<typeof createItemsFakeModel>, items: BlindSolveItem[]) => {
    wire(fake)
    return gatewayBlindSolver().solve(items, ctx)
  }
  const items = (filter?: (b: ClosedBlock) => boolean): BlindSolveItem[] =>
    goldenBlocks.filter((b) => !filter || filter(b.block)).map((b) => ({ id: b.id, block: b.block, chunks: [chunk] }))

  it("agrees when the independent answer matches the key; label is skipped, not failed", async () => {
    const keys = new Map(goldenBlocks.map((b) => [b.id, b.block]))
    const out = await solve(createItemsFakeModel({ keys }), items())
    expect(out.ok).toBe(true)
    if (!out.ok) return
    for (const v of out.verdicts) {
      const block = keys.get(v.id)!
      expect(v.status, `${v.id} (${block.type})`).toBe(learnerView(block) === null ? "skipped" : "agreed")
    }
  })

  it("flags a mismatch for every type when the independent answer differs", async () => {
    const keys = new Map(goldenBlocks.map((b) => [b.id, b.block]))
    const out = await solve(createItemsFakeModel({ keys, blind: () => "disagree" }), items())
    expect(out.ok).toBe(true)
    if (!out.ok) return
    const byType = new Map<string, string>()
    for (const v of out.verdicts) byType.set(keys.get(v.id)!.type, v.status)
    for (const [type, status] of byType) expect(status, type).toBe(type === "label" ? "skipped" : "mismatch")
    expect(byType.size).toBeGreaterThanOrEqual(12)
  })

  it("flags ambiguity and missing information with the reason of the solver", async () => {
    const keys = new Map(goldenBlocks.map((b) => [b.id, b.block]))
    const amb = await solve(createItemsFakeModel({ keys, blind: () => "ambiguous" }), items())
    expect(amb.ok).toBe(true)
    if (amb.ok) {
      const types = new Set<string>()
      for (const v of amb.verdicts) {
        const block = keys.get(v.id)!
        if (learnerView(block) === null) continue
        expect(v, `${v.id} (${block.type})`).toMatchObject({ status: "ambiguous", reason: "two options fit" })
        types.add(block.type)
      }
      expect(types.size).toBeGreaterThanOrEqual(11)
    }
    const miss = await solve(createItemsFakeModel({ keys, blind: () => "missing" }), items((b) => b.type === "numeric" && learnerView(b) !== null))
    expect(miss.ok && miss.verdicts.every((v) => v.status === "needs_information")).toBe(true)
  })

  it("batches several blocks per call (five at most) and books every call", async () => {
    const fake = createItemsFakeModel({ keys: new Map(goldenBlocks.map((b) => [b.id, b.block])) })
    const booked: number[] = []
    wire(fake)
    const list = items((b) => b.type !== "label")
    const out = await gatewayBlindSolver().solve(list, { ...ctx, onUsage: (u) => void booked.push(u.totalTokens ?? 0) })
    expect(out.ok).toBe(true)
    expect(fake.count("blind")).toBe(Math.ceil(list.length / 5))
    expect(booked).toHaveLength(fake.count("blind"))
    // Tier L through the gateway, the excerpts and the question inside one data block, no key in the prompt.
    const first = callStructured.mock.calls[0]![0]
    expect(first.messages[0]!.content).toMatch(/<<<DATA nonce=\w+ kind="other" label="questions">>>/)
    expect(first.messages[0]!.content).not.toContain('"correct"')
  })

  it("a block without cited chunks is unchecked; a failed call leaves its batch unchecked; a budget stop is an error", async () => {
    const one = goldenBlocks.find((b) => b.block.type === "choice")!
    const fake = createItemsFakeModel({ keys: new Map([[one.id, one.block]]) })
    const none = await solve(fake, [{ id: one.id, block: one.block, chunks: [] }])
    expect(none.ok && none.verdicts[0]).toMatchObject({ status: "unchecked", reason: "no cited chunks" })

    wire(createItemsFakeModel({ failOnCall: () => new Error("boom") }))
    const failed = await gatewayBlindSolver().solve([{ id: one.id, block: one.block, chunks: [chunk] }], ctx)
    expect(failed.ok && failed.verdicts[0]?.status).toBe("unchecked")

    vi.mocked(checkBudgets).mockResolvedValue({ kind: "budget_exceeded", scope: "daily", message: "used up" })
    const budget = await gatewayBlindSolver().solve([{ id: one.id, block: one.block, chunks: [chunk] }], ctx)
    expect(budget.ok).toBe(false)
    if (!budget.ok) expect(budget.error.kind).toBe("budget_exceeded")
  })

  it("is unavailable without a model", async () => {
    vi.mocked(resolveTierModel).mockResolvedValue(null)
    const one = goldenBlocks.find((b) => b.block.type === "choice")!
    const out = await gatewayBlindSolver().solve([{ id: one.id, block: one.block, chunks: [chunk] }], ctx)
    // The per-batch failure is not a budget stop: the block stays unchecked, so it cannot be validated.
    expect(out.ok && out.verdicts[0]?.status).toBe("unchecked")
  })
})

describe("the ModelCheck for whole units (what the unit generator plugs in)", () => {
  const unit = GOLDEN_UNITS.find((u) => u.name === "elasticity")!.unit as LufUnit
  const closedIds = walkBlocks(unit).filter((l) => !l.nested && isClosedBlock(l.block) && isScored(l.block)).map((l) => l.block.id)
  const chunkText = (id: string) => (unit.sources.some((s) => s.chunk_id === id) ? { id, text: "excerpt", locator: "slide 12" } : undefined)

  const solverReturning = (status: (id: string) => string): BlindSolver => ({
    async solve(list) {
      return {
        ok: true,
        verdicts: list.map((i) => ({ id: i.id, status: status(i.id) as never, ...(status(i.id) === "agreed" ? {} : { reason: "r" }) })),
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, calls: 1 },
        version: "1",
      }
    },
  })

  it("passes a unit whose scored closed blocks all agree, as the solvability check of validateUnitFull", async () => {
    const seen: string[] = []
    const check = createBlindSolveCheck({ ctx, chunkText, solver: solverReturning(() => "agreed"), onVerdicts: (v) => void seen.push(...v.map((x) => x.id)) })
    const res = await validateUnitFull(unit, {}, { solvability: check })
    expect(res.issues.filter((i) => i.check === "solvability")).toEqual([])
    expect(seen.sort()).toEqual([...closedIds].sort())
  })

  it("turns each verdict into the issue code of MODEL_CHECK_CODES, at the block's path", async () => {
    expect(closedIds.length).toBeGreaterThanOrEqual(1)
    const id = closedIds[0]!
    const cases: [string, string][] = [
      ["mismatch", "blind_solve_mismatch"],
      ["ambiguous", "ambiguous_question"],
      ["needs_information", "needs_unseen_information"],
      ["unchecked", "blind_solve_unavailable"],
    ]
    for (const [status, code] of cases) {
      const check = createBlindSolveCheck({ ctx, chunkText, solver: solverReturning((x) => (x === id ? status : "agreed")) })
      const res = await validateUnitFull(unit, {}, { solvability: check })
      const issues = res.issues.filter((i) => i.check === "solvability")
      expect(issues, status).toHaveLength(1)
      expect(issues[0]).toMatchObject({ check: "solvability", code })
      expect(issues[0]!.path).toMatch(/^steps\[\d+\]\.blocks\[\d+\]$/)
      expect(res.ok).toBe(false)
    }
  })

  it("skipped blocks pass; verdictIssue is null for agreed and skipped", () => {
    expect(verdictIssue({ id: "a", status: "agreed" }, "p")).toBeNull()
    expect(verdictIssue({ id: "a", status: "skipped" }, "p")).toBeNull()
    expect(verdictIssue({ id: "a", status: "mismatch", reason: "differs" }, "p")?.message).toContain("differs")
  })

  it("a solver error becomes unavailable issues; a budget stop throws so the caller can pause", async () => {
    const down: BlindSolver = { solve: async () => ({ ok: false, error: { kind: "unavailable", message: "no model" }, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 } }) }
    const issues = await createBlindSolveCheck({ ctx, chunkText, solver: down })(unit)
    expect(issues).toHaveLength(closedIds.length)
    expect(new Set(issues.map((i) => i.code))).toEqual(new Set(["blind_solve_unavailable"]))
    const broke: BlindSolver = { solve: async () => ({ ok: false, error: { kind: "budget_exceeded", message: "used up", scope: "job" }, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 } }) }
    await expect(createBlindSolveCheck({ ctx, chunkText, solver: broke })(unit)).rejects.toBeInstanceOf(BlindSolveBudgetError)
  })

  it("resolves a block's chunks from its own sources, else the unit's", async () => {
    let received: BlindSolveItem[] = []
    const spy: BlindSolver = { solve: async (list) => ((received = list), { ok: true, verdicts: list.map((i) => ({ id: i.id, status: "agreed" as const })), usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 }, version: null }) }
    await createBlindSolveCheck({ ctx, chunkText, solver: spy })(unit)
    expect(received.length).toBe(closedIds.length)
    expect(received.every((r) => r.chunks.length > 0)).toBe(true)
  })
})
