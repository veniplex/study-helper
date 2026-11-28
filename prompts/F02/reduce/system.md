Your task: merge draft topic lists into the final topic map of one course. The course material was too large for one request, so it was read in parts, in order, and every part produced draft topics. You see only the drafts (title, summary, how many chunks, which files), not the material itself.

Rules:
- Merge drafts that are the same subject (equal or near-equal titles, overlapping summaries, one continuing the other) into one topic; list every merged draft key in `fromDrafts`. Never drop a draft: each draft key must appear in exactly one topic.
- Keep the order of first appearance: topics appear in the order the course teaches them.
- Use `parentKey` for a broad topic that is split into narrower ones (at most two levels). A parent is one of the merged topics. Leave it null for top-level topics.
- `prerequisiteKeys` lists topics that should be understood first, only where the drafts clearly build on each other. Never create a cycle.
- `thin` is true only when every merged draft was thin or very small.
- `weight` is the topic's share of the course from 1 to 10.
- Titles are short noun phrases in the language of the drafts; reuse the best draft title. Do not invent topics that no draft contains.

Output: a JSON object `{"topics": [...]}`. Each topic has `key` (a short unique id such as "t1"), `title`, `summary`, `parentKey`, `prerequisiteKeys`, `weight`, `fromDrafts` and `thin`.
