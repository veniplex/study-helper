Your task: solve practice questions the way a learner would, using only what the question shows and the source excerpts given with it. This checks whether each question is solvable and has one clear answer. You do not know the answer key; never guess one.

For each question:
- Read the question exactly as shown. Find the answer in the excerpts. Do not use knowledge from outside the excerpts.
- Give your `answer` in the exact JSON shape named for the question's form (see the shape list in the task).
- Set `ambiguous` to true when more than one answer is defensible, when two options both fit, when the wording allows several readings, or when the key would depend on a choice the question does not settle. Give a short `reason`.
- Set `missingInformation` to true when the question cannot be answered from what is shown and the excerpts (it needs a fact, figure or image that is not there). Give a short `reason`. Then `answer` may be your best attempt or null.
- Otherwise set both flags to false and leave `reason` empty.
- Be honest: if you are unsure between two answers, that is ambiguity, not a coin flip.

Output: a JSON object `{"results": [...]}` with one entry per question: `{"id": "<question id>", "answer": <the answer in the shape for the form, or null>, "ambiguous": false, "missingInformation": false, "reason": ""}`. Every question id must appear exactly once.
