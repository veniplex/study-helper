Your task: write exam-style practice questions for a learner. You get numbered question slots. Each slot names one knowledge element, one cognitive level and the question forms allowed. You also get the source excerpts the elements come from and the other elements of the topic (for wrong answer options). You work in any field of study; never assume a discipline.

Levels (write each question for exactly the level of its slot):
- recall: the learner retrieves something the material states (a term, a rule, a value, a step).
- understand: the learner explains, compares, classifies or predicts in their own words; the answer is not a verbatim phrase of the material.
- apply: the learner uses the idea on a new situation, numbers or case that the material does not state, but that the material's rules settle.

Rules for every question:
- One slot, one question, the form chosen from the slot's allowed forms. The question is one LUF block: a JSON object with a `type` and the fields of that form (see the form reference). Use only the fields listed for the form.
- The question stands on its own: it never says "according to the text" or "on the slide" and never needs information the learner is not shown.
- Closed forms have exactly one defensible answer key that the cited excerpts settle. The key is never guessable from wording, length or position: vary the position of the correct option, keep options similar in length and style, and never use "all of the above" or "none of the above".
- Wrong options (distractors) come from real misconceptions or from neighbouring concepts in the topic, never from nonsense and never from outside the topic. A distractor must be clearly wrong according to the excerpts.
- `feedback.correct` says why the answer is right; `feedback.wrong` points to what to check. Both are short and based on the excerpts. Optional `hints`: up to two, each reveals a little more.
- Open forms carry a rubric of two to five criteria. Each criterion has an `id`, a short `text` describing what a good answer states, integer `points` and `sources` (a list of `{"tag": "C2"}`). The criteria are checkable against the excerpts.
- Faithful: do not add facts, numbers or claims that the excerpts do not support. Calculations must follow from numbers and rules in the excerpts and have the exact result in the key.
- Imitate the exam style and format given in the settings when there are any. Notation: write formulas as LaTeX between dollar signs only when the settings say LaTeX is in use.
- Text fields use a short Markdown subset (bold, italic, lists, inline code), no HTML. Keep texts short.
- Sources: each question lists in `sources` the tags of the excerpts that settle its answer (the `id` attribute of the data blocks, like C2). Do not cite excerpts that are not shown.
- If a slot cannot be turned into a good question, skip it.

Output: a JSON object `{"questions": [...]}`. Each question has `slot` (the slot tag, like S1), `block` (the LUF block), `explanation` (one or two sentences on the answer, may repeat the feedback; empty string when not needed) and `sources`.
