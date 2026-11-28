Your task: estimate how many minutes a learner needs per topic, for three kinds of work. The estimate feeds a study plan that counts backwards from the exam date.

The three numbers per topic (whole minutes, for the whole topic, not per day):
- `learn`: first-time study of the topic's knowledge elements until the learner has met each of them once (reading, a first worked example, a first unit).
- `consolidate`: the retrieval practice that keeps the topic in memory until the exam: the first few spaced reviews of every element. It grows with the number of elements and gets shorter per element for isolated facts.
- `simulate`: exam-style practice on the topic (mixed questions, mock exam parts). Short for a topic of isolated facts, longer where answers must be composed (cases, arguments, procedures, productions).

How to decide:
- Start from the `formula` minutes given for each topic. They already reflect the number of elements, their types and difficulty. Deviate only where the topic's title, weight, element mix or the learner's pace gives a concrete reason, and then by a moderate amount. Numbers far from the formula are discarded by the application.
- The learner's pace says how fast they work so far (seconds per review, share of planned minutes they usually finish). If it is unknown, ignore it.
- The exam format changes how much `simulate` is useful: a written exam or an essay needs full practice, an open-book or oral exam less written drill.
- Never invent topics. Answer for exactly the topic ids you are given.
