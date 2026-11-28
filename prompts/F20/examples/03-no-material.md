Input (shortened): week {"activeDays": 3, "doneMinutes": 120, "plannedMinutes": 120}, course "Organic chemistry" has 0 knowledge elements, calibration sureAnswers 40, sureWrongShare 0.3.
Output: {"statements": [
 {"text": "Three study days and all 120 planned minutes done this week.", "action": {"verb": "start_session"}},
 {"text": "Organic chemistry has no material yet, so the plan has nothing to schedule for it.", "action": {"verb": "add_material", "ref": "<course id of Organic chemistry>"}},
 {"text": "30 percent of the answers you were sure about were wrong. Trying to recall before checking sharpens that.", "action": {"verb": "start_session"}}
]}
