Input sample: slot S1: element E1 (argument) "Unreliable narrator", level understand, forms: short_answer. Excerpt C1: "A narrator is unreliable when the reader has reason to doubt the narrator's account, for example because of bias, limited knowledge or contradictions in the story."

Expected result:

{"questions":[{"slot":"S1","block":{"type":"short_answer","prompt":"In your own words: when does a reader call a narrator unreliable, and what can cause this?","rubric":[{"id":"r1","text":"Says the reader has reason to doubt the narrator's account","points":2,"sources":[{"tag":"C1"}]},{"id":"r2","text":"Names at least one cause such as bias, limited knowledge or contradictions","points":2,"sources":[{"tag":"C1"}]}],"max_chars":300},"explanation":"","sources":["C1"]}]}
