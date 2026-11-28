Input sample: slot S1: element E1 (procedure) "Primary survey order", level recall, forms: order. Excerpt C1: "The primary survey follows the order airway, breathing, circulation, disability, exposure."

Expected result:

{"questions":[{"slot":"S1","block":{"type":"order","prompt":"Put the steps of the primary survey in order.","items":[{"id":"i1","text":"Breathing"},{"id":"i2","text":"Exposure"},{"id":"i3","text":"Airway"},{"id":"i4","text":"Disability"},{"id":"i5","text":"Circulation"}],"correct_order":["i3","i1","i5","i4","i2"],"feedback":{"correct":"Airway comes first, exposure last.","wrong":"Think about which problem threatens life fastest."}},"explanation":"The order is airway, breathing, circulation, disability, exposure.","sources":["C1"]}]}
