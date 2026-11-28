# LUF core (Learning Unit Framework 1.0)

Pure TypeScript implementation of the LUF in `docs/rework/ai-functions-and-luf-spec.md` (sections 5, 6, 7.2 to 7.4, 9.4).
No React, no database, no network, no `eval`. It runs unchanged on the server and in the browser.

## What the library guarantees

- **Strict schema.** `unitSchema` (zod) accepts exactly LUF 1.0: 28 block types, no unknown block type, no unknown property at any depth, all format limits of 5.2 (2 to 6 steps, 1 to 5 blocks per step, text at most 60 words, tables at most 5 rows by 6 columns, option and rubric limits). `lufJsonSchema()` emits the matching JSON Schema (draft-07, `additionalProperties: false` everywhere) for structured-output mode and for `GET /luf/schema`. Rules JSON Schema cannot express (exactly-one-of, rectangular tables, word counts, reserved names) are enforced only by the zod schema, so always validate with `validateUnit`, never with the JSON Schema alone.
- **Safe expressions.** Tokenizer, parser and evaluator for the language of 5.2. Identifiers are looked up in a `Map` or by own-property only, so `constructor` or `__proto__` are ordinary unknown identifiers. Expressions are limited to 500 characters and 40 levels of nesting. Every failure is a typed `ExprError` (`parse_error`, `unknown_identifier`, `unknown_function`, `wrong_arity`, `division_by_zero`, `non_finite`, `type_error`, ...).
- **Deterministic scoring.** `scoreBlock` is pure and gives the same result on client and server (7.3). It scores malformed answers as 0 and throws only when the block itself is broken (`numeric.answer_expr` does not evaluate).
- **A reducer, not a component.** `sessionReducer` holds all unit behaviour (steps, attempts, hints, `show_if`, the primary button of 5.3, events). Time is passed in with each action.
- **Validators return data.** `validateUnit` never throws and returns `{ check, path, code, message }` issues in the order of table 7.2.

## Public API (`import ... from "@/lib/luf"`)

| Area | Names |
| --- | --- |
| Constants | `LUF_VERSION`, `LIMITS`, `BLOCK_TYPES` (and the four family lists), `STEP_KINDS`, `PATTERN_IDS`, `KNOWLEDGE_TYPES`, `COGNITIVE_LEVELS` |
| Schema | `unitSchema`, `stepSchema`, `blockSchema`, `blockSchemas`, `variableSchema`, `lufJsonSchema()` |
| Types | `LufUnit`, `LufStep`, `LufBlock`, `BlockOfType<T>`, `ClosedBlock`, `OpenBlock`, `InputBlock`, `AnswerOf<T>`, `AnswerMap`, `ScoreResult`, `ScorePart`, `PatternId`, `StepKind`, ... |
| Expressions | `parseExpression`, `evaluate`, `evaluateExpression`, `collectIdentifiers`, `collectBlockRefs`, `collectFunctions`, `staticCheck`, `ExprError` and subclasses |
| Variables | `resolveVariables`, `orderVariables`, `variableDependencies` |
| Format | `formatValue`, `formatNumber` |
| Blocks | `walkBlocks`, `isScored`, `pointsOf`, `maxAttemptsOf`, `maxScoreOf`, `isClosedBlock`, `isOpenBlock`, `isInputBlock` |
| Scoring | `scoreBlock`, `isAnswerComplete`, `answerSchemas`, one `scoreX` per closed block type, `normalizeText`, `matchesAccept`, `parseNumeric` |
| Session | `createSession`, `sessionReducer`, `reduceSession`, `primaryButton`, `visibleBlocks`, `isBlockVisible`, `hintsShown`, `feedbackText`, `pendingOpenBlocks`, `unitScore`, `blockReader` |
| Rating | `ratingForOutcome`, `adjustForConfidence`, `affectsSchedule`, `ratingsForUnit` |
| Patterns | `PATTERNS`, `patternsForKnowledgeType`, `choosePattern`, `matchPatternSequence` |
| Validation | `validateUnit`, `validateUnitFull`, `checkSchema`, `checkReferences`, `checkExpressions`, `checkAnswerKeys`, `checkLanguageAndLength`, `checkPatternRules`, `ModelCheck`, `MODEL_CHECK_CODES`, `CHECK_ORDER` |
| Examples | `GOLDEN_UNITS` and the eight unit fixtures in `examples/` |

### Session in a nutshell

```ts
let s = createSession(unit)
s = sessionReducer(s, { type: "start", now: Date.now() })
s = sessionReducer(s, { type: "answer", blockId: "b5", answer: ["b"], now })   // draft answer; sliders take a number
s = sessionReducer(s, { type: "check", now })                                  // when primaryButton(s).label === "Check"
s = sessionReducer(s, { type: "next", now })                                   // "Next" or "Finish"
// open blocks: after "check" they are `grading`; send pendingOpenBlocks(s) to F13, then
s = sessionReducer(s, { type: "open_graded", blockId, score, maxScore, now })
s.events // unit_started, block_answered, unit_finished (also returned by reduceSession)
```

### Validation in a nutshell

```ts
const r = validateUnit(json, { knownFigureIds, knownChunkIds, expectedLanguage: "en" })
if (!r.ok) repair(r.issues)           // [{ check: "answer_keys", path: "steps[1].blocks[0].correct[0]", code: "correct_not_in_options", message }]
// with the model checks of 7.2 plugged in by a later package:
const full = await validateUnitFull(json, opts, { solvability, grounding })
```

When the schema check fails nothing else runs (the document cannot be traversed). The model checks run only when schema, references, expressions and answer keys found nothing. A model check is `(unit) => ValidationIssue[] | Promise<...>`; use `check: "solvability"` or `"grounding"` and the codes in `MODEL_CHECK_CODES`.

## Decisions the spec left open

Format
- **Ids.** Block, option, item and step ids match `^[A-Za-z][A-Za-z0-9_-]{0,39}$` and may not equal an `Object.prototype` member (`constructor`, `toString`, ...). Variable names match `^[A-Za-z][A-Za-z0-9_]{0,31}$` and may not be a keyword or function name. Ids are unique unit-wide, including blocks nested in `reveal` and `stepper`.
- **Required fields.** `prompt` is required for `choice`, `numeric` and all open blocks, optional elsewhere. `feedback` is optional; when present it needs `correct` and `wrong` (`hints` optional, at most 3). Unit `sources` has at least one entry; block-level `sources` are optional (not enforced, see Grounding).
- **Defaults** (no zod defaults, so fixtures stay faithful; use the helpers): `scored` is true for every input block except `self_explain` (false, per 6.3); `points` 1; `max_attempts` 2. Open blocks are graded once (one attempt, no hints). Their maximum score is the rubric total.
- **`level`** is one of `recall understand apply`, the same three values as `COGNITIVE_LEVELS` in `src/lib/model`.
- **`metadata`** on the unit holds only `unmet_need`.
- **`choice`**: `multiple` defaults to `correct.length > 1`. Single choice is all or nothing. Multiple choice gives partial credit `max(0, (hits - wrong) / correct.length)`; full credit and `correct` only for the exact set.
- **`true_false`** statements have an `id`. **`cloze`** gaps are `{ [gapId]: { accept[], options? } }`, `strict` is per block. `strict` also exists on `label` and `table_fill`.
- **`numeric`**: exactly one of `answer` / `answer_expr`. `tolerance` is absolute (default 0) or percent with `tolerance_type: "percent"`. The learner's answer is a string or number: decimal comma, thousands separators and a trailing unit are parsed (`"12,5 kg"`). If a unit is typed it must match `unit` or `accept_units` (case-insensitive); if omitted it is accepted (the renderer shows the unit next to the field). A unit typed on a block without a unit is wrong. Equality uses a 1e-9 relative epsilon.
- **`order` / `timeline`**: parts are the correct-order items found in the longest correct subsequence. Unknown ids and duplicates in the answer are dropped. `timeline.dates` maps event id to a date label shown after checking.
- **`match`**: `right` may hold more items than `left` (distractors); each left item has exactly one pair and right items are not reused.
- **`label`**: `x`, `y` are percent of the figure, 0 to 100 from the top left. **`table_fill`**: blanks have ids; the underlying cell string must be `""`.
- **`highlight`**: targets are `[start, end)` character offsets into `text` or `code`. A target is found when selections cover at least 50 percent of it; a selection touching no target is a stray and costs one target's worth (the score never goes below 0; the penalty appears as a part `stray`). `max_selections` defaults to the number of targets; further selections are ignored when scoring.
- **`stepper`**: `steps` are `{ shown }` or `{ md?, input }` with `input` a `choice`, `numeric` or `cloze` without scoring fields. The answer is a map from the input block's id to that input's answer. Every input step weighs the same; the stepper's own `points`, `scored`, `max_attempts` apply.
- **`reveal`**: `show_if` is the generic visibility condition of the block; content opens on tap (`toggle_reveal`). Nested content is limited to display blocks other than `reveal`, at most 3.
- **`plot`**: `x.var` is overridden over `[min, max]` while all other variables keep their current value; `marker_expr` gives the y value of the marker drawn at the current value of `x.var`. **`state_text`**: the renderer shows the first case whose `when` is true, or nothing.
- **Limits beyond the table**: `callout`, `state_text` cases and stepper texts also hold at most 60 words; options 2 to 6, order items 2 to 8, pairs 2 to 6, buckets 2 to 4, categorize items 2 to 10, rubric 1 to 6 criteria, 2 plot series, `estimated_minutes` an integer 3 to 8.

Expressions
- Comparisons do not chain (`1 < x < 3` is a parse error). `not` binds looser than comparisons. `-2^2` is `-4`, `2^3^2` is `512`. `%` is the JavaScript remainder. `+` also concatenates two strings; other mixed types are `type_error`. `==` compares numbers with an epsilon and never coerces. `and`/`or` need booleans and short-circuit; `if` evaluates only the taken branch.
- `answer(id)` returns the learner's answer as a scalar: the option id (several, sorted and joined by `,`), the parsed number for `numeric`, the slider value, the text, otherwise a `,`-joined or JSON string; `""` when unanswered. `correct(id)` is false until the block is checked correct; `attempts(id)` counts checks.
- Variables bound to a slider must have `initial`. Variables in a cycle or depending on a failed variable are reported and left out of the values.

Validators
- **Expressions check** samples every slider at min, max and each step (at most 25 points per slider, full cross product up to 500 combinations, otherwise one-at-a-time sweeps plus corners) and plots at 21 points. `show_if` and `state_text` conditions are probed with an empty answer state; a type error there is ignored.
- Unknown names and cycles are reported once, by the references check.
- **Pattern rules**: the sequence of 5.4 is data in `patterns.ts`. `practice` is optional in `playground` (the 5.1 example has none) and may repeat in `worked_example` and `case_walkthrough` (the spec says "fading steps" and "branching"); `produce_and_review` gets a final `check` (5.2 wins over the table). Core blocks are a minimum, not a whitelist: the unit needs at least one of them, other blocks are allowed (6.6 itself uses `order`, `label` and `categorize` in `case_walkthrough`).
- **Language** is a stop-word heuristic for en, de, fr, es, it, nl, pt over the learner-facing prose (titles, text, prompts, feedback; not answer keys or code). It fires only with at least 25 words, 5 hits and a clear margin; other languages are not checked. `expectedLanguage` compares base language tags.
- **Language and length** repeats the limits the schema already enforces so it also works on documents that skipped the schema.

Session and rating
- **Primary button.** `Check` while a visible scored block has a complete unchecked answer (enabled), or has never been answered (disabled), or is being graded (disabled). Otherwise `Next`, or `Finish` on the last step. After a wrong answer with attempts left the learner may move on; editing the answer makes `Check` return. Blocks hidden by `show_if` never block and never count. Only complete answers can be checked (`isAnswerComplete`).
- A block is locked (`resolved`) when correct, out of attempts or graded. The score of a block is that of its last check; there is no decay per attempt. The unit score sums the scored blocks that were visible at some point.
- `timeMs` in `block_answered` is the time since the step was entered or the block was last checked.
- **Rating** (`ratingForOutcome`): correct on the first check is `good`, on a later check `hard`; not fully correct uses the score percent (80 or more `good`, 50 to 79 `hard`, else `again`). "Wrong" for the confidence rule means not fully correct. "One extra step" is returned as `extraShortenSteps: 1`; applying it is the scheduler's job. Several blocks on one knowledge element give the lowest rating. A block without `knowledge_element_id` uses the unit's only element, otherwise it is reported as unlinked.

## How to add a block type (9.4)

1. **Schema entry** in `schema.ts`: build the strict object with `base("name")` (and `inputMeta` for input blocks), add it to `blockSchema` and `blockSchemas`, add the name to the right list in `limits.ts`.
2. **Scoring rule** in `scoring.ts` for closed blocks: an answer type in `AnswerMap`, a schema in `answerSchemas`, a `scoreX` function, a case in `scoreBlock` and `isAnswerComplete`. Open and dynamic blocks need no scoring.
3. **Validator rules**: the answer-key checks in `validate/answer-keys.ts`, new expression sites in `validate/sites.ts`, references in `validate/references.ts`, id duplicates and prose for the language check.
4. **Golden example**: use the type in a fixture in `examples/` (the test `uses every one of the 28 block types` must be updated to the new count).
5. **Version bump**: increase `LUF_VERSION` in `limits.ts` (and the literal accepted by `unitSchema`), then tests: `scoring.test.ts`, `schema.test.ts`, `validate.test.ts`.
6. **Renderer component** (outside this package) built from Bento Pop parts.

## Files

`schema.ts`, `types.ts`, `limits.ts`, `blocks.ts`, `expr/`, `variables.ts`, `format.ts`, `scoring.ts`, `session.ts`, `rating.ts`, `patterns.ts`, `validate/`, `examples/`, `index.ts`. Tests sit next to the code (`*.test.ts`).
