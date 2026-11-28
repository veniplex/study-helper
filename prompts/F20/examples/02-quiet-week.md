Input (shortened): week {"activeDays": 1, "doneMinutes": 25, "plannedMinutes": 180}, course "Anatomy" exam in 30 days, readiness 0.55 (change -0.06), planStatus "tight", shortfallMin 0.
Output: {"statements": [
 {"text": "One study day this week, 25 minutes. A short session today keeps the plan within reach.", "action": {"verb": "start_session"}},
 {"text": "Anatomy dropped 6 points to 55 percent with 30 days to go. The plan can rebalance around the quiet week.", "action": {"verb": "rebalance_plan", "ref": "<course id of Anatomy>"}},
 {"text": "Reviews are due again soon. Ten minutes of reviews cover most of them.", "action": {"verb": "start_session"}}
]}
