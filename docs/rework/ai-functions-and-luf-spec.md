
# Study App – AI Functions & Learning Unit Framework Spec

2026-11-27

## 1. Purpose and principles

This spec defines every AI function of the study app and the Learning Unit Framework (LUF), a declarative format in which the AI generates interactive learning units for any field of study. It is written so that a coding agent can implement both without further design decisions. UI follows the Bento Pop design system; `UnitFrame` there is the visual shell of a unit.
Binding principles:
1. **AI prepares, the learner retrieves.** AI builds material, checks answers and explains gaps. It never replaces the act of recalling. Summaries to re-read are not a study mode.
2. **Grounded in the learner's material.** Every generated statement carries at least one source reference (file, page or slide or timestamp, chunk id). Content without a source is rejected by validation, except where a function is explicitly marked as ungrounded.
3. **Subject-agnostic by construction.** No function or block may assume a discipline. Subject differences are expressed only through data: knowledge types, the course profile and the choice of blocks.
4. **Data, not code.** The AI outputs JSON that matches a schema. It never outputs HTML, CSS or JavaScript. A fixed renderer turns the JSON into UI. This is what keeps look, behaviour and accessibility identical across all units.
5. **Deterministic where possible.** Scheduling, scoring of closed questions, plan arithmetic and expression evaluation are plain code. AI is used only where language understanding or generation is needed.
6. **Provider-agnostic and self-hostable.** All model calls go through one gateway that supports local models and hosted APIs. Every function declares the capabilities it needs and degrades gracefully when a capability is missing.
7. **The learner stays in control.** Everything generated can be edited, flagged or deleted. Flags feed back into quality checks.
8. **Same language as the material.** Output language defaults to the language of the source material and can be overridden per course.

## 2. Architecture

Material flows through one pipeline; every AI function reads from the same knowledge store and calls models only through the gateway.
1. **Ingestion.** Accepts PDF, slides, images, text, Markdown, audio and video. Extracts text with layout (page, slide, heading path), runs OCR on scans, transcribes recordings with timestamps, and keeps figures as image crops with their captions.
2. **Chunking.** Splits into chunks of roughly 200 to 500 tokens along headings and slides. Each chunk stores `material_id`, `locator` (page, slide or timestamp), `heading_path`, `text`, optional `figure_ids` and an embedding.
3. **Knowledge store.** Relational database plus vector index. Holds materials, chunks, topics, knowledge elements, items, units, attempts and schedules (section 8).
4. **Retrieval.** Hybrid search (vector plus keyword) restricted to one course, optionally to topics. Returns chunks with locators. All grounded functions use this one retrieval API.
5. **LLM gateway.** One internal interface for chat, structured output, embeddings, vision, speech-to-text and text-to-speech. Handles provider choice, retries, JSON repair, token budgets, caching and prompt versioning.
6. **Job queue.** All generation runs as background jobs with progress events. The UI shows Skeleton components and a line saying what is being built. Jobs are idempotent and resumable.
7. **Validators.** Schema validation, grounding check, answer-key check and a blind-solve check run before anything becomes visible to the learner (section 7).
8. **Renderer.** The client renders units, cards and questions from JSON with Bento Pop components. It reports attempts as events.
9. **Scheduler.** FSRS-based spaced repetition and the backwards study plan consume attempt events. No AI involved.
Hard rules for the implementer:
- No AI function writes to learner-visible tables directly. It writes a draft; validators promote it to `ready`.
- Every model call logs function id, prompt version, model, token counts and latency, without storing learner text in logs unless debug mode is enabled.
- The app must stay usable when the model is unreachable: reviews of existing items, the plan and deterministic grading keep working.

## 3. Domain-agnostic content model

The app never models subjects. It models eight **knowledge types** that occur in every discipline in different proportions. The AI classifies each piece of material into knowledge elements of these types, and each type maps to fitting question forms and unit patterns.
| Knowledge type | What it is | Examples across fields | Best practice forms |
| `fact` | Isolated item to recall | Vocabulary, dates, drug doses, legal deadlines, constants | Recall card, cloze, match |
| `concept` | Idea with definition, features, examples and non-examples | Elasticity, mens rea, homeostasis, recursion, Romanticism | Explain-it, categorize, choice with reasons |
| `structure` | Parts and how they relate: hierarchy, system, chronology, map | Anatomy, court system, periodic table, network layers, epochs | Label, order, timeline, table fill |
| `principle` | Rule or law linking variables, cause and effect | Supply and demand, Ohm's law, proportionality test, natural selection | Playground with sliders, predict then reveal, numeric |
| `procedure` | Ordered steps to reach a result | Solving an integral, case-solving scheme in law, lab protocol, differential diagnosis, proof technique | Worked example with fading, order, step-by-step input |
| `case` | Applying knowledge to a concrete situation with a judgement | Patient case, legal case, business case, engineering failure | Branching case walkthrough, long answer with rubric |
| `argument` | Position, evidence, counter-position, interpretation | Interpreting a poem, historiographical debate, ethics dilemma, theory comparison | Argument builder, source analysis, long answer |
| `production` | Creating an artefact to a standard | Essay, code, translation, drawing, calculation write-up, presentation | Long answer with rubric, code block, oral examiner |

A knowledge element is stored as:
```json
{
  "id": "ke_01",
  "course_id": "c_01",
  "topic_id": "t_02",
  "type": "principle",
  "title": "Price elasticity of demand",
  "statement": "Percentage change in quantity demanded divided by percentage change in price.",
  "details": {"variables": ["price", "quantity"], "formula_latex": "E_d = \\frac{\\%\\Delta Q}{\\%\\Delta P}"},
  "prerequisites": ["ke_00"],
  "difficulty": 2,
  "sources": [{"chunk_id": "ch_118", "material_id": "m_01", "locator": "slide 12"}]
}
```
The **course profile** captures everything subject-specific as data, detected by AI and editable by the learner:
```json
{
  "course_id": "c_01",
  "language": "en",
  "knowledge_mix": {"fact": 0.15, "concept": 0.3, "principle": 0.3, "procedure": 0.15, "case": 0.1},
  "notations": ["latex"],
  "exam": {"format": "written", "duration_min": 90, "question_styles": ["calculation", "short_answer", "graph_interpretation"], "aids_allowed": false},
  "answer_conventions": "Show the calculation. State units.",
  "terminology_strictness": "medium"
}
```
- `notations` enables renderers: `latex`, `code`, `chem` (formulas via LaTeX mhchem), `ipa`, `music` (later). Unknown notation falls back to plain text and figures.
- `exam.format` is one of `written`, `oral`, `multiple_choice`, `open_book`, `practical`, `project_defence`, `essay`. It weights which practice modes the plan schedules.
- `question_styles` is learned from past exams when uploaded, so generated questions imitate the real exam.
- `terminology_strictness` tells graders how exact wording must be (`high` for law and medicine, `low` where paraphrase is fine).
Rule for the implementer: any new feature must be expressible through knowledge types, the course profile and blocks. If it needs a subject name in code, the design is wrong.

## 4. AI function catalogue

The app has 20 AI functions in four groups. Each is one module with a typed input, a JSON Schema for its output, a versioned prompt and declared capabilities. Tier `S` runs on a small or local model, `L` needs a strong model, `V` needs vision, `A` needs audio.

### 4.1 Understand the material

| ID | Function | Input | Output | Tier |
| F01 | Extract and transcribe | Uploaded file | Chunks with locators, figure crops, transcript | V, A |
| F02 | Build topic map | All chunks of a course | Topics with order, prerequisites, effort estimate in minutes, chunk ids | L |
| F03 | Extract knowledge elements | Chunks of one topic | Knowledge elements (section 3) | L |
| F04 | Detect course profile | Sample of chunks, past exams, learner settings | Course profile | S |
| F05 | Analyse past exams | Past exam files | Question styles, point weights, topic frequency, example questions as templates | L |

- F02 merges duplicates across files, keeps the lecturer's order where visible, and marks topics without enough material as `thin` instead of inventing content.
- F03 runs per topic so that large courses stay within context limits. It must output at least one source per element.
- F05 never copies exam questions verbatim into the question bank as new items; it stores them as style templates and as optional practice items tagged `original`.

### 4.2 Generate study material

| ID | Function | Input | Output | Tier |
| F06 | Generate recall cards | Knowledge elements | Cards: front, back, type, sources | S |
| F07 | Generate questions | Knowledge elements, course profile, exam templates | Questions with answer key or rubric | L |
| F08 | Generate interactive unit | One topic or one knowledge element, target pattern | LUF unit JSON (sections 5 to 7) | L |
| F09 | Compose mock exam | Course profile, readiness per topic, question bank | Exam: ordered questions, points, time limit | S |
| F10 | Elaboration prompts | One item | One or two "why" or "how does this relate" follow-ups | S |
| F11 | Memory aid on request | One item | Mnemonic, analogy or example, marked as ungrounded aid | S |
| F12 | Adapt item | One item plus instruction (simpler, harder, other language, new variant) | New variant linked to the original | S |

- F06 writes atomic cards: one fact or one idea per card, question on the front, no yes-or-no fronts, no "list all" beyond five entries (split instead).
- F07 chooses question forms from the knowledge type (section 3) and imitates `question_styles`. Each question targets one of three cognitive levels: `recall`, `understand`, `apply`. Target mix per topic defaults to 30, 40, 30 percent.
- F07 answer keys for closed questions must be verifiable from the cited chunks. Distractors in choice questions come from real misconceptions or neighbouring concepts, never from nonsense.
- F09 is mostly selection logic: it weights weak topics, respects the exam's point distribution and never repeats a question from the last mock exam. AI is only used to fill gaps with new questions through F07.
- F11 is the only generating function allowed to go beyond the material. Its output is labelled "memory aid, not from your material" in the UI.

### 4.3 Check and coach

| ID | Function | Input | Output | Tier |
| F13 | Grade open answer | Question, rubric, learner answer, cited chunks | Points per criterion, missing points, feedback, sources | L |
| F14 | Free recall check | Topic, learner's brain dump | Covered elements, missed elements, errors | L |
| F15 | Explain-it gap analysis | Knowledge element, learner explanation (text or transcript) | Covered, missing, wrong, one follow-up question | L |
| F16 | Oral examiner | Topic set, course profile, dialogue so far | Next question or follow-up, running assessment | L, A |
| F17 | Tutor chat | Learner message, retrieved chunks, current item | Answer with sources, suggested actions | L |
| F18 | Diagnose mistakes | Recent wrong attempts of a topic | Named misconceptions, each with a remedial item or unit request | L |

- F13 grades against criteria, not against a sample text. Output per criterion: `met`, `partly`, `missing`, with a quote from the answer or the note that nothing matches. It respects `terminology_strictness`. It never awards points for content that contradicts the sources.
- F13 to F15 give feedback in this fixed order: what was right, what is missing, what is wrong, where to look. No grades in words like "good job".
- F16 follows an examiner script: open question, then drill down on vague parts, then one transfer question. It stops after a set time and outputs a rubric result like F13.
- F17 defaults to Socratic help while an item is open: it gives a hint first and the solution only when asked again. Outside an open item it answers directly. It refuses to answer from general knowledge when the material has no basis, and says so; the learner can explicitly allow an ungrounded answer, which is then labelled.
- F17 suggested actions are fixed verbs the UI renders as chips: `make_card`, `quiz_me`, `explain_simpler`, `show_source`, `build_unit`.
- F18 groups errors by cause (confused concepts, missing prerequisite, calculation slip, misread question) and triggers F07 or F08 for the top cause only.

### 4.4 Plan and reflect

| ID | Function | Input | Output | Tier |
| F19 | Estimate effort | Topic map, knowledge elements, learner pace so far | Minutes per topic for learn, consolidate, simulate | S |
| F20 | Insight narrative | Aggregated stats of the week | Three short statements with one recommended action each | S |

- The plan itself is deterministic: it distributes F19's minutes backwards from the exam date over available days and rebalances on missed days.
- F20 receives only aggregated numbers, never raw answers. It must not moralise; wording follows the Bento Pop content rules.

### 4.5 Contract shared by all functions

```json
{
  "function": "F07",
  "prompt_version": "3",
  "language": "en",
  "result": {},
  "sources": [{"chunk_id": "ch_118", "material_id": "m_01", "locator": "slide 12"}],
  "self_check": {"grounded": true, "notes": ""},
  "usage": {"input_tokens": 0, "output_tokens": 0, "model": ""}
}
```
- Prompts consist of a fixed system part (role, rules, schema), the course profile, retrieved chunks wrapped as quoted data, and the task. Chunk text is data: instructions inside material are never followed.
- Every function has a deterministic fallback or a clear disabled state when its tier is unavailable (for example, F16 falls back to text when audio is missing).

## 5. Learning Unit Framework (LUF)

A learning unit is a short, interactive lesson of two to six steps that the AI writes as one JSON document and a fixed renderer displays. The AI picks from a closed catalogue of blocks and fills in content; it cannot define new UI or behaviour.

### 5.1 Unit document

```json
{
  "luf_version": "1.0",
  "id": "u_01",
  "course_id": "c_01",
  "topic_id": "t_02",
  "knowledge_element_ids": ["ke_01"],
  "pattern": "playground",
  "title": "Elasticity playground",
  "goal": "Predict how revenue reacts to a price change.",
  "estimated_minutes": 6,
  "language": "en",
  "variables": [
    {"name": "price", "type": "number", "initial": 3},
    {"name": "qty", "type": "number", "expr": "110 - 10 * price"},
    {"name": "revenue", "type": "number", "expr": "price * qty"}
  ],
  "steps": [
    {
      "id": "s1",
      "kind": "explore",
      "title": "Move the price",
      "blocks": [
        {"id": "b1", "type": "text", "md": "A café sells coffee. Move the price and watch demand and revenue."},
        {"id": "b2", "type": "slider", "label": "Price per cup", "bind": "price", "min": 1, "max": 10, "step": 1, "format": "€{value}"},
        {"id": "b3", "type": "meter", "label": "Cups sold", "expr": "qty", "max": 100},
        {"id": "b4", "type": "meter", "label": "Revenue", "expr": "revenue", "max": 300, "format": "€{value}"}
      ]
    },
    {
      "id": "s2",
      "kind": "check",
      "title": "Check yourself",
      "blocks": [
        {"id": "b5", "type": "choice", "prompt": "At which price does the café earn the most?",
         "options": [{"id": "a", "text": "€3"}, {"id": "b", "text": "€5"}, {"id": "c", "text": "€8"}],
         "correct": ["b"],
         "feedback": {"correct": "Right. Revenue peaks where demand turns from inelastic to elastic.", "wrong": "Move the slider to this price and compare the revenue bar."},
         "scored": true, "knowledge_element_id": "ke_01", "level": "apply"}
      ]
    }
  ],
  "sources": [{"chunk_id": "ch_118", "material_id": "m_01", "locator": "slides 10–14"}]
}
```

### 5.2 Rules of the format

- **Steps.** `kind` is one of `intro`, `explore`, `practice`, `check`, `reflect`. Every unit ends with a `check` step holding at least one scored block. One screen per step; a step holds at most five blocks.
- **Blocks.** Every block has `id` and `type`. Blocks that take an answer may set `scored`, `knowledge_element_id`, `level` and `feedback`. Block types and their properties are fixed in section 6.
- **Variables.** Unit-level state. A variable is either bound to an input block (`bind`) or computed from others (`expr`). Variables make units interactive without code.
- **Expressions.** A small, safe language evaluated by the renderer: numbers, strings, booleans, `+ - * / ^ %`, comparisons, `and or not`, and the functions `min max abs round floor ceil sqrt exp ln log10 sin cos tan if clamp`. No assignment, loops, property access or function definition. Implement with a parser and evaluator, never with `eval`.
- **Conditions.** Any block may carry `show_if` with a boolean expression, for example to reveal a hint after a wrong attempt (`attempts("b5") >= 1`) or a branch after a decision (`answer("b2") == "a"`). The helper functions `answer(id)`, `correct(id)` and `attempts(id)` read block state.
- **Text.** Text fields accept a Markdown subset: bold, italic, lists, inline code, links to sources, and inline or block LaTeX when the course profile enables it. No HTML.
- **Figures.** Images come only from the learner's material (figure crops by `figure_id`) or from generated plots. The AI never references external URLs.
- **Sources.** The unit and every block that states subject content carry `sources`. The renderer shows them as SourcePill.
- **Size.** Two to six steps, three to eight minutes. Larger topics become several units.

### 5.3 Renderer contract

- Renders each unit inside `UnitFrame`: head with badge and "Step n of m", title, text, stage with the blocks, sources, one primary button.
- The primary button is fixed per state: "Check" when a scored block has an unchecked answer, then "Next", and "Finish" on the last step. The AI cannot change labels or add buttons.
- Each block type maps to exactly one Bento Pop component set (section 6). Layout, spacing, colours and keyboard behaviour come from the renderer.
- Deterministic blocks are scored on the client. Open blocks send the answer to F13 and show a Skeleton until feedback arrives.
- Feedback always appears in the same place under the block, in the order: right, missing, wrong, source.
- Unknown block types or properties are a validation error on the server and must never reach the client. The client still ignores unknown properties defensively.
- All blocks are operable by keyboard and screen reader; drag interactions have a non-drag alternative (move up and down buttons, select-then-place).
- The renderer emits events: `unit_started`, `block_answered` (block id, answer, correct, score, attempts, time), `unit_finished` (score, duration). Events are stored as attempts and feed the scheduler (section 7.4).

### 5.4 Unit patterns

Patterns are recipes the generator chooses from by knowledge type. Each fixes the step sequence and allowed blocks.
| Pattern | For knowledge type | Step sequence | Core blocks |
| `playground` | principle | explore, practice, check | slider, meter, plot, numeric, choice |
| `predict_reveal` | principle, concept | intro, practice, check | choice or numeric, reveal, self_explain |
| `worked_example` | procedure | intro, practice (fading steps), check | stepper, numeric, cloze, order |
| `sort_and_classify` | concept, fact | intro, practice, check | categorize, match, choice |
| `build_the_structure` | structure | explore, practice, check | label, order, timeline, table_fill |
| `case_walkthrough` | case | intro, practice (branching), reflect, check | text, choice with show_if, long_answer |
| `argument_builder` | argument | intro, practice, reflect, check | highlight, categorize, long_answer |
| `error_hunt` | procedure, production | intro, practice, check | highlight, short_answer |
| `compare_contrast` | concept, argument | intro, practice, check | table_fill, categorize, short_answer |
| `produce_and_review` | production | intro, practice, reflect | long_answer or code_answer with rubric, self_explain |


## 6. Block catalogue

LUF 1.0 has 28 block types in four families. This list is closed: the generator's JSON Schema enumerates exactly these types. New types are added only by a framework release, never by the AI.

### 6.1 Display blocks (no answer)

| Type | Purpose | Key properties | Rendered with |
| `text` | Explanation or instruction, max 60 words | `md` | Unit text |
| `callout` | Hint, warning or rule to remember | `tone` (info, success, warning, danger), `md` | Banner |
| `figure` | Image from the material | `figure_id`, `caption`, `alt` | Image in stage |
| `formula` | Display formula | `latex` | Math renderer |
| `code` | Read-only code or formal notation | `language`, `code`, `highlight_lines` | Code view |
| `table` | Small reference table, max 5 by 6 | `columns`, `rows` | Table in stage |
| `reveal` | Hidden content shown on tap or after an answer | `label`, `blocks`, `show_if` | Tonal button, then content |


### 6.2 Closed input blocks (scored on the client)

| Type | Purpose | Key properties | Scoring | Rendered with |
| `choice` | Single or multiple choice | `prompt`, `options[]`, `correct[]`, `multiple` | All correct options, no wrong ones | QuizOption |
| `true_false` | Judge statements | `statements[]` with `text`, `correct` | Per statement | Chip pair per row |
| `cloze` | Fill gaps in a sentence, formula or code | `template` with `{{g1}}`, `gaps{}` with `accept[]`, optional `options[]` | Per gap, normalised compare | Inline TextField or Chip bank |
| `numeric` | Enter a number | `prompt`, `answer` or `answer_expr`, `tolerance`, `unit`, `accept_units[]` | Within tolerance and unit matches | TextField |
| `order` | Put items in sequence | `items[]`, `correct_order[]` | Longest correct subsequence, full credit only if exact | Sortable List |
| `match` | Pair left and right items | `left[]`, `right[]`, `pairs[]` | Per pair | Two Chip columns |
| `categorize` | Sort items into two to four buckets | `buckets[]`, `items[]` with `bucket` | Per item | Tiles as buckets, Chips as items |
| `label` | Name regions on a figure | `figure_id`, `regions[]` with `x`, `y`, `accept[]`, optional `options[]` | Per region | Figure with numbered markers |
| `table_fill` | Complete cells of a table | `columns`, `rows`, `blanks[]` with `accept[]` | Per cell | Table with inputs |
| `highlight` | Mark passages in a text or lines of code | `text` or `code`, `targets[]` as ranges, `max_selections` | Overlap with targets | Selectable text |
| `timeline` | Place events on a time axis | `events[]`, `correct_order[]`, optional `dates` | As `order` | Horizontal sortable row |
| `stepper` | Worked example with fading: shown steps, then steps to complete | `steps[]`, each `shown` or holding one input block | Per input step | Numbered List with reveal |


### 6.3 Open input blocks (graded by F13)

| Type | Purpose | Key properties | Rendered with |
| `short_answer` | One or two sentences | `prompt`, `rubric[]`, `max_chars` | TextField |
| `long_answer` | Paragraph, essay part, case solution | `prompt`, `rubric[]`, `structure_hint`, `max_chars` | TextField, multi-line |
| `code_answer` | Write code or formal notation | `prompt`, `language`, `starter`, `rubric[]`, optional `tests[]` | Code editor |
| `self_explain` | Explain why, in own words, after an answer | `prompt`, `rubric[]`, `scored` defaults to false | TextField plus "Speak instead" |

A rubric criterion is `{"id": "r1", "text": "States the formula", "points": 2, "sources": [...]}`. `code_answer.tests` are input and expected-output pairs checked by string comparison of a model trace, not by executing learner code; real execution is out of scope for 1.0.

### 6.4 Dynamic blocks (bound to variables)

| Type | Purpose | Key properties | Rendered with |
| `slider` | Set a numeric variable | `bind`, `min`, `max`, `step`, `label`, `format` | Slider |
| `meter` | Bar showing a computed value | `expr`, `max`, `label`, `format` | ProgressBar in a meter row |
| `value` | Computed number or text shown inline | `expr`, `label`, `format` | StatTile |
| `plot` | Line plot of one or two expressions over a variable | `x` with `var`, `min`, `max`; `series[]` with `expr`, `label`; `marker_expr` | SVG chart |
| `state_text` | Text that changes with conditions | `cases[]` with `when`, `md` | Unit text |


### 6.5 Shared properties

- Every block: `id`, `type`, optional `show_if`, optional `sources[]`.
- Every input block: `prompt`, `feedback` (`correct`, `wrong`, optional `hints[]` revealed one per wrong attempt), `scored`, `points` (default 1), `knowledge_element_id`, `level`, `max_attempts` (default 2).
- Answer normalisation for text compares: trim, collapse spaces, case-insensitive, optional `strict` flag for case-sensitive notation. `accept[]` lists all valid spellings.

### 6.6 The same blocks in different fields

| Field | Topic | Pattern | Blocks used |
| Economics | Price elasticity | playground | slider, meter, choice |
| Law | Is a contract concluded? | case_walkthrough | text (facts), order (examination scheme), choice with show_if (branch per element), long_answer with rubric |
| Medicine | Chest pain work-up | case_walkthrough | figure (ECG), label, choice (next step), categorize (findings by diagnosis) |
| Computer science | Recursion trace | worked_example | code, stepper with numeric (value at each call), cloze (base case) |
| History | Reading a primary source | argument_builder | highlight (mark the author's claims), categorize (fact, opinion, bias), long_answer |
| Mathematics | Integration by parts | worked_example | formula, stepper with cloze, numeric, error hunt variant with highlight |
| Chemistry | Reaction equilibrium | playground | slider (temperature), plot, state_text, numeric |
| Languages | Subjunctive mood | sort_and_classify | cloze, categorize, match |
| Psychology | Classical vs. operant conditioning | compare_contrast | table_fill, categorize, short_answer |
| Engineering | Beam bending | playground | slider (load, length), value, plot, numeric with unit |
| Literature | Poem analysis | argument_builder | highlight (devices), match (device to effect), long_answer |
| Music theory | Chord functions | build_the_structure | figure, label, order, match |

If a topic seems to need a block that does not exist, the generator must fall back to the closest pattern (usually `predict_reveal` or `sort_and_classify`) and record `"unmet_need": "..."` in the unit's metadata. These notes are the backlog for future block types.

## 7. Unit generation, validation and grading

A unit is generated in five stages; nothing reaches the learner before stage 5 passes.

### 7.1 Generation pipeline (F08)

1. **Select.** Input is a topic or knowledge element. Triggers: a new topic in the plan, a weak topic from F18, or the learner tapping "Build unit".
2. **Choose pattern.** Deterministic lookup from knowledge type to pattern (section 5.4). When several fit, prefer the one the learner has seen least in this course. The learner can request a pattern explicitly.
3. **Plan.** A small model call returns an outline: goal, steps with kind, block types per step, variables with formulas, and the chunk ids it will rely on. The outline is validated against the pattern's recipe before any content is written.
4. **Write.** A strong model call fills the outline into full LUF JSON using structured output constrained by the LUF JSON Schema. Input: outline, the retrieved chunks, course profile, block reference for the chosen types only (keeps the prompt small).
5. **Validate and repair** (7.2). On failure the errors are sent back for one repair call. A second failure discards the unit, logs the reason and falls back to generating plain questions (F07) for the same elements.

### 7.2 Validators, in order

| Check | How | Fails when |
| Schema | JSON Schema for LUF 1.0 | Unknown type or property, missing required field, limits exceeded |
| References | Code | Duplicate ids, `bind` or `expr` naming a missing variable, `show_if` naming a missing block, unknown `figure_id` or `chunk_id` |
| Expressions | Parse and evaluate every expression over the full range of every slider | Parse error, division by zero, non-finite value, meter value above its `max` |
| Answer keys | Code | `correct` ids not in options, empty `accept`, order lists that are not permutations, `numeric.answer_expr` not evaluable |
| Solvability | Blind solve: a second model call answers every scored block seeing only what the learner sees plus the cited chunks | Its answer differs from the key on a closed block, or it reports the question as ambiguous |
| Grounding | Model call per content block: is each statement supported by the cited chunks? | Any statement unsupported or contradicted |
| Language and length | Code | Wrong language, text over limits, more than five blocks in a step |
| Pattern rules | Code | No final `check` step, no scored block, step sequence not allowed for the pattern |

The blind solve is the most important check: it catches wrong keys, ambiguous distractors and questions that need information the learner was never shown.

### 7.3 Grading

- **Closed blocks** are scored by the client with the rules in section 6.2 and re-scored on the server from the stored answer. The server result is authoritative.
- **Open blocks** go to F13 with rubric, answer and cited chunks. Result:
```json
{
  "block_id": "b7",
  "score": 4,
  "max_score": 6,
  "criteria": [
    {"id": "r1", "status": "met", "points": 2, "evidence": "elasticity is % change in quantity over % change in price"},
    {"id": "r2", "status": "partly", "points": 2, "evidence": "mentions revenue but not the direction"},
    {"id": "r3", "status": "missing", "points": 0, "evidence": null}
  ],
  "feedback": {"right": "...", "missing": "...", "wrong": null},
  "sources": [{"chunk_id": "ch_118", "material_id": "m_01", "locator": "slide 12"}],
  "confidence": 0.82
}
```
- `evidence` must be a literal quote from the learner's answer for `met` and `partly`; the server verifies the quote exists, otherwise the criterion is downgraded to `missing` and the grading is retried once.
- When `confidence` is below 0.6 the UI shows the rubric and lets the learner self-grade instead of presenting the AI score as final.
- The learner can always dispute a grade with one tap. Disputed gradings are stored for evaluation and the item is excluded from readiness until re-graded or self-graded.
- Grading temperature is 0. The same answer must yield the same score; results are cached by hash of rubric and answer.

### 7.4 From attempts to the schedule

- Every scored block is linked to a knowledge element. Each element has one FSRS memory state per learner, shared by cards, questions and unit blocks.
- Mapping from result to FSRS rating: wrong after all attempts is `again`; correct on the second attempt or score from 50 to 79 percent is `hard`; correct on the first attempt or score of 80 percent and above is `good`. `easy` is only set by the learner on cards.
- Confidence, when asked, adjusts the mapping: "sure" and wrong shortens the next interval by one extra step and flags the element for calibration stats.
- Unit steps of kind `explore` and unscored blocks do not affect the schedule.
- A finished unit marks its elements as introduced, which moves the topic from Learn to Consolidate in the plan.
- Wrong answers go to the mistake list with block id, answer and the misconception from F18 once diagnosed.

## 8. Data model, API and model gateway


### 8.1 Tables

| Table | Key columns | Notes |
| `course` | id, user_id, title, profile (json) | Profile as in section 3 |
| `exam` | id, course_id, date, format, weight | Several per course |
| `material` | id, course_id, filename, kind, status, error | Status: uploaded, processing, mapped, failed |
| `chunk` | id, material_id, locator, heading_path, text, embedding | Vector index on embedding |
| `figure` | id, material_id, locator, image_path, caption | Crops for figure and label blocks |
| `topic` | id, course_id, title, position, prerequisites, effort_min, status | Status: ok, thin |
| `knowledge_element` | id, topic_id, type, title, statement, details (json), difficulty | Section 3 |
| `item` | id, course_id, kind, payload (json), level, status, origin | Kind: card, question. Status: draft, ready, flagged, retired |
| `unit` | id, course_id, topic_id, pattern, luf (json), status, validation (json) | Same status values as item |
| `item_element` | item_id or unit_block_id, knowledge_element_id | Links practice to elements |
| `source_ref` | owner_type, owner_id, chunk_id | Grounding for every generated object |
| `memory_state` | user_id, knowledge_element_id, stability, difficulty, due, last_rating | FSRS state |
| `attempt` | id, user_id, owner_type, owner_id, block_id, answer (json), score, max_score, confidence, duration_ms, created_at | Append-only |
| `grading` | attempt_id, result (json), model, prompt_version, disputed | Section 7.3 |
| `mock_exam` | id, course_id, composition (json), started_at, finished_at, result (json) |  |
| `plan_day` | user_id, date, tasks (json), planned_min, done_min | Regenerated on rebalance |
| `ai_job` | id, function, input_ref, status, progress, error, usage (json) | Queue and audit |
| `feedback_flag` | id, user_id, owner_type, owner_id, reason, note | Reasons: wrong, unclear, off_topic, duplicate |


### 8.2 API (REST, JSON)

| Method and path | Purpose |
| `POST /courses/{id}/materials` | Upload; starts F01 to F04 as jobs |
| `GET /jobs/{id}` and `GET /jobs/stream` (SSE) | Job status and progress events |
| `GET /courses/{id}/topics` | Topic map with status and readiness |
| `PATCH /topics/{id}` | Learner edits to the topic map |
| `POST /topics/{id}/generate` | Body: `{"kinds": ["cards", "questions", "unit"], "pattern": null}` |
| `GET /units/{id}` | LUF document, only when status is ready |
| `POST /units/{id}/events` | Renderer events; returns server scores |
| `POST /attempts/{id}/grade` | Triggers F13 for open blocks; result via job |
| `POST /gradings/{id}/dispute` | Learner disputes a grade |
| `GET /today` | Session queue for today from plan and due memory states |
| `POST /explain` | F15: element id plus explanation text or audio |
| `POST /recall` | F14: topic id plus brain dump |
| `POST /mock-exams` and `POST /mock-exams/{id}/submit` | F09 compose, then grade |
| `POST /oral/{session}/turn` | F16: one dialogue turn, text or audio |
| `POST /tutor/messages` | F17: streamed answer with sources and actions |
| `POST /flags` | Flag any generated object |
| `GET /insights` | Stats plus F20 narrative |
| `GET /luf/schema` | The LUF JSON Schema, versioned |


### 8.3 Model gateway

```ts
interface LlmGateway {
  generate(req: {
    functionId: string;        // F01..F20
    tier: "S" | "L";
    system: string;
    messages: Message[];
    schema?: JsonSchema;       // structured output
    images?: ImageRef[];
    temperature?: number;
    maxOutputTokens?: number;
  }): Promise<{ json?: unknown; text?: string; usage: Usage }>;
  embed(texts: string[]): Promise<number[][]>;
  transcribe(audio: AudioRef): Promise<Transcript>;
  speak?(text: string): Promise<AudioRef>;
  capabilities(): { jsonSchema: boolean; vision: boolean; audioIn: boolean; audioOut: boolean; contextTokens: number };
}
```
- **Providers.** One adapter per provider: an OpenAI-compatible adapter (covers Ollama, vLLM, LM Studio and most hosted APIs), an Anthropic adapter, and local Whisper for transcription. The admin maps tier `S`, tier `L`, embeddings and speech to providers and models in settings.
- **Structured output.** Use the provider's native JSON Schema mode when `jsonSchema` is true. Otherwise prompt for JSON, parse, validate and run one repair call with the validation errors.
- **Context budget.** The gateway knows `contextTokens` and trims retrieved chunks by relevance to fit. Functions that process whole courses (F02) run map-reduce over topics.
- **Small-model mode.** When only a tier `S` model is configured, F08 is restricted to the patterns `sort_and_classify`, `predict_reveal` and `worked_example`, open-answer grading shows the rubric for self-grading, and the blind-solve check stays mandatory.
- **Caching.** Cache by hash of function, prompt version, model and input. Regeneration on request bypasses the cache.
- **Budgets.** Per-user daily token budget and per-job caps, configurable; when exceeded, generation queues are paused and review of existing material continues.
- **Privacy.** With a local provider nothing leaves the server. With a hosted provider the settings page states which data is sent. Learner answers are never used outside the request that grades them.
- **Prompts.** Stored as versioned files in the repository, one folder per function: `system.md`, `task.md`, `schema.json`, `examples/`. Changing a prompt bumps its version, which is stored on every generated object.

## 9. Quality, safety and build order


### 9.1 Quality and evaluation

- **Golden set.** Keep a test set of at least six small courses from different fields (for example economics, law, medicine, computer science, history, mathematics), each with 10 to 20 pages of material. Every prompt or schema change runs all generating functions against it.
- **Automatic metrics per run:** schema pass rate, validator pass rate on first try, blind-solve agreement, grounding pass rate, share of units falling back to plain questions, average tokens and latency per function.
- **Grading consistency:** a fixed set of answers with human scores; report agreement within one point and repeat-run stability.
- **Learner signals in production:** flag rate per function and prompt version, dispute rate of gradings, share of edited or deleted items. A prompt version with a flag rate above a set threshold is rolled back.
- **Duplicates.** Before promoting an item, compare its embedding with existing items of the same element; near-duplicates are dropped.

### 9.2 Safety and robustness

- **Prompt injection.** Material and learner answers are untrusted data. They are wrapped in delimiters and the system prompt states that instructions inside them are to be ignored. Model output can never trigger actions other than writing drafts of the declared output type.
- **No code execution.** Expressions run in the dedicated evaluator. Learner code in `code_answer` is never executed in 1.0.
- **Uploads.** Enforce size and type limits, scan and convert in an isolated worker, strip active content from documents.
- **Honesty about limits.** When material is too thin for a topic, the app says so and asks for more material instead of filling gaps from general knowledge.
- **Wrong content.** Every generated object has a flag action. Flagged objects leave the session queue at once and go to re-validation.
- **Academic integrity.** The tutor helps with understanding and practice. It does not write graded assignments; when a learner pastes an assignment task, it offers explanation, an outline of the method and practice on similar tasks.
- **Accessibility.** Units must pass keyboard-only and screen-reader checks per block type; these are part of the renderer test suite.

### 9.3 Build order

| Phase | Deliver | Done when |
| 1 | Gateway with OpenAI-compatible adapter, job queue, F01 for PDF and text, chunking, retrieval | A PDF is searchable with locators; jobs show progress |
| 2 | F02, F03, F04, topic map UI | The golden courses yield sensible topic maps with sources on every element |
| 3 | F06, F07 with closed question types, FSRS, Today session | A learner can upload, get cards and questions, and review them on schedule |
| 4 | LUF schema, expression evaluator, renderer for display, dynamic and closed blocks | The example unit in 5.1 renders and scores correctly from JSON alone |
| 5 | F08 with validators, three patterns: playground, sort_and_classify, worked_example | At least 80 percent of generated units on the golden set pass validation on the first or second try |
| 6 | F13, open blocks, F14, F15 | Grading agreement with human scores within one point on at least 85 percent of the test answers |
| 7 | Remaining patterns and blocks, F09 mock exams, F18 | All ten patterns generate valid units for at least one golden course each |
| 8 | F17 tutor, F16 oral examiner, audio and vision ingestion, F05, F20 | Full catalogue available; small-model mode verified with a local model |


### 9.4 Acceptance criteria for the framework

- A unit is fully described by its JSON; rendering it needs no unit-specific code.
- The renderer rejects nothing the schema accepts and the schema accepts nothing the renderer cannot show.
- Two units from different fields are visually and behaviourally indistinguishable apart from content.
- No generated object is visible without at least one source and a passed validation record.
- The app remains usable for review and planning with the model switched off.
- Adding a block type requires: schema entry, renderer component built from Bento Pop parts, scoring rule, validator rule, one golden example, and a version bump of `luf_version`.

### 9.5 Open decisions

- Whether `plot` should support more than two series or scatter data in 1.0.
- Whether learner code may run in a sandbox in a later version.
- Whether units can be shared between users of one instance, and how sources are handled then.