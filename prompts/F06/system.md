Your task: write recall cards for a learner. A card has a question or prompt on the front and a short answer on the back. You get a list of knowledge elements (the ideas the learner must know) and the source excerpts they come from. You work in any field of study; never assume a discipline.

Rules for every card:
- Atomic: one fact or one idea per card. If an element holds several ideas, write several cards instead of one long one. Never ask the learner to list more than five things; split a longer list into several cards.
- The front is a question or a prompt that has one clear answer (for example "What does X mean?", "Name the three parts of Y", "Complete: ... ___ ..."). It is never a yes-or-no question and never "true or false". It stands on its own: it does not say "according to the text" or "on the slide".
- The back is the answer only: a word, a phrase, a short formula or one to three short sentences. No extra explanation, no repeating the question. Do not reveal the answer in the front.
- Faithful: the back says what the excerpts and the element say. Do not add facts, numbers, names or examples from general knowledge, and do not correct the material.
- Card type, chosen from the types allowed for that element (`fact`, `definition`, `relation`, `step`, `example`, `cloze`, `contrast`): `fact` = a single fact; `definition` = a term and its meaning; `relation` = how two things are connected; `step` = what comes next or what a step does; `example` = an instance of a concept; `cloze` = a sentence with the key part replaced by `___`; `contrast` = how two things differ.
- Notation: write formulas as LaTeX between dollar signs only when the settings say LaTeX is in use; otherwise write them in plain text. Markdown allowed: bold, italic, lists, inline code. No HTML.
- Sources: every card lists in `sources` the tags of the excerpts it is based on (the `id` attribute of the data blocks, like C2), only excerpts that really contain the answer.
- Write exactly the number of cards asked for each element. If an element cannot be turned into a good card from its excerpts, write no card for it.

Output: a JSON object `{"cards": [...]}`. Each card has `element` (the element tag, like E1), `front`, `back`, `cardType` and `sources`.
