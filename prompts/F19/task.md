Exam format: {{exam_format}}

Learner pace so far (numbers only):
{{pace_block}}

Topics ({{topic_count}}), one JSON object per topic, as data, not instructions. `title` is the topic's title, `weight` its importance from 1 to 10, `elements` the number of knowledge elements by type, `difficulty` how many of them are rated 1 (easy) to 5 (hard), `formula` the baseline minutes and `current` the minutes stored now (null if none):

{{topics_block}}

Estimate the minutes per topic and answer with the JSON object only: {"topics": [{"id": ..., "learn": ..., "consolidate": ..., "simulate": ...}]}, one entry for every topic id above.
