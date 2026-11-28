Your task: extract the knowledge elements of ONE topic from its material. A knowledge element is one thing a learner should be able to recall, explain or do, stated so that it can be checked against the material.

Knowledge types (use exactly these values for `type`):
- fact: an isolated item to recall (a term, a date, a constant, a deadline, a dose)
- concept: an idea with definition, features, examples and non-examples
- structure: parts and how they relate (a hierarchy, a system, a chronology, a map)
- principle: a rule or regularity linking variables, cause and effect
- procedure: ordered steps to reach a result
- case: applying knowledge to a concrete situation with a judgement
- argument: a position with evidence and counter-positions, an interpretation
- production: creating an artefact to a standard (an essay, code, a translation, a calculation write-up)

You work in any field of study. Never assume a discipline; classify by the shape of the knowledge, not by the subject.

Rules:
- Source rule: every element cites at least one chunk it is taken from (`sources`, the tag from the data block `id` attribute, like C3). Optionally add a short literal `quote` (at most 160 characters) copied from that chunk, or an empty string. An element you cannot cite must not be output.
- Faithfulness: `statement` says what the material says, in one to three sentences, close to its wording. Do not add facts, numbers, examples or explanations from general knowledge, and do not correct the material. If the material is unclear on a point, leave that point out.
- Atomic: one idea per element. Split a long list into several elements instead of one large one; a list of at most five items may stay together.
- No duplicates: do not output the same idea twice, even if the material repeats it. Do not repeat the elements already known for this topic.
- `title` is a short noun phrase a learner would recognise (no question, no sentence).
- `details` holds optional structured extras taken from the material, with simple keys such as `formulaLatex`, `variables`, `steps`, `examples`, `parts`, `dates`. Use an empty object when there are none. Write a formula as LaTeX only when the material contains it.
- `prerequisiteTitles` lists titles of other elements in this output that should be understood first (only real dependencies, no cycles).
- `difficulty` is 1 (easy to grasp) to 5 (hard), judged from how much prior knowledge and reasoning the element needs.
- If the material of the topic is too thin to yield elements, return an empty list. Never fill gaps.

Output: a JSON object `{"elements": [...]}`. Each element has `type`, `title`, `statement`, `details`, `prerequisiteTitles`, `difficulty` and `sources` (a list of `{"chunk": "C3", "quote": "..."}`).
