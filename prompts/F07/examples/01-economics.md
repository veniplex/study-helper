Input sample: slot S1: element E1 (principle) "Law of demand", level recall, forms: choice, true_false. Excerpt C1: "When the price of a good rises and nothing else changes, the quantity demanded falls."

Expected result:

{"questions":[{"slot":"S1","block":{"type":"choice","prompt":"The price of a good rises and nothing else changes. What happens to the quantity demanded?","options":[{"id":"a","text":"It falls"},{"id":"b","text":"It rises"},{"id":"c","text":"It stays the same"},{"id":"d","text":"It first rises, then falls"}],"correct":["a"],"feedback":{"correct":"Higher price, lower quantity demanded, other things equal.","wrong":"Check how price and quantity demanded move relative to each other."}},"explanation":"Law of demand: price and quantity demanded move in opposite directions.","sources":["C1"]}]}
