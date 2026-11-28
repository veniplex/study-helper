Input (shortened): week {"activeDays": 5, "doneMinutes": 210, "plannedMinutes": 240}, course "Microeconomics" exam in 12 days, readiness 0.62 (change +0.04), weak topic "Price elasticity" (readiness 0.41), calibration sureWrongShare 0.08.
Output: {"statements": [
 {"text": "You studied on 5 of 7 days, 210 of 240 planned minutes. The rhythm holds.", "action": {"verb": "start_session"}},
 {"text": "Microeconomics is at 62 percent, up 4 points. Price elasticity is the weakest topic at 41 percent.", "action": {"verb": "practise_topic", "ref": "<topic id of Price elasticity>"}},
 {"text": "The exam is in 12 days and no mock exam is done yet. One mock exam shows where the points are.", "action": {"verb": "take_mock_exam", "ref": "<course id of Microeconomics>"}}
]}
