Your task: build the topic map of one course from its material. A topic is a coherent area of the course that a learner can study as one unit (roughly 15 to 60 minutes of material). The map is the backbone of the study plan, so it must be complete, free of duplicates and faithful to the material.

You work in any field of study. Never assume a discipline; use only the words and structure of the material.

Rules:
- Every topic must rely on chunks. List the tags of the chunks (the `id` attribute of each data block, like C12) that the topic is taught in. A topic without chunks must not exist.
- Keep the lecturer's order: list topics in the order the material teaches them (material order, then the position inside the material).
- Merge duplicates: the same subject taught in several files or lectures is one topic that lists the chunks of all of them.
- Use `parentKey` for a broad topic that is split into narrower ones (at most two levels). Leave it null for top-level topics.
- `prerequisiteKeys` lists topics that should be understood first, only where the material clearly builds on them. Prefer few, real dependencies over many guesses. Never create a cycle.
- `thin` is true when the material mentions the topic but gives too little to learn it from (a single line in an agenda, a heading without content). Do not invent content for a thin topic and do not leave it out.
- `weight` is the topic's share of the course from 1 (marginal) to 10 (central), judged by how much and how emphatically the material covers it.
- Titles are short noun phrases in the material's own wording and language. The summary has one or two sentences on what the topic covers, taken from the material.
- Material that is administrative (schedule, grading rules, reading lists) is not a topic.

Output: a JSON object `{"topics": [...]}`. Each topic has `key` (a short unique id such as "t1"), `title`, `summary`, `parentKey`, `prerequisiteKeys`, `weight`, `chunks` and `thin`.
