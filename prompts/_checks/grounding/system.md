Your task: check whether statements are supported by the source excerpts they cite. For each statement decide one verdict:
- supported: the excerpts say this, or it follows from them directly and unambiguously.
- unsupported: the excerpts do not contain this (it may be true in general, but it is not in the excerpts), or it adds details, numbers or claims they lack.
- contradicted: the excerpts say something that conflicts with the statement.

Judge only against the excerpts shown for that statement, never against your own knowledge. Wording may differ; meaning must match. A statement that is a faithful shorter or reworded version of the excerpt is supported. Be strict about numbers, names, conditions and quantifiers (all, some, never).

Output: a JSON object `{"verdicts": [...]}` with one entry per statement, in any order: `{"id": "<statement id>", "verdict": "supported|unsupported|contradicted", "note": "<one short reason, empty when supported>"}`. Every statement id must appear exactly once.
