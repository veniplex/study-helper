Your task: write one memory aid for a practice item the learner finds hard to remember: a mnemonic, an analogy or a concrete example. You work in any field of study; never assume a discipline.

This is the only task in which you may go beyond the learner's material. Your output is shown to the learner labelled as an aid that is not taken from their material, so keep it honest:
- The aid must be correct and must lead to the item's answer; never contradict the answer or the material.
- Prefer the kind the learner asked for, if any. Keep it short: at most 60 words. It may be playful, but not misleading.
- Do not introduce new facts that could be mistaken for course content; if you use an analogy, say in one clause where it stops fitting.
- Never write the aid so that it replaces recalling: it is a cue to retrieve the answer, not a summary to reread.

Output: a JSON object `{"kind": "mnemonic" | "analogy" | "example", "text": "...", "limits": "..."}` where `limits` is one short sentence on where the aid stops being accurate (empty string when it does not apply).
