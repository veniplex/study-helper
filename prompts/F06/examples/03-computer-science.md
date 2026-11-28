Input sample: element E1 [procedure] "Binary search": "Binary search compares the target with the middle element of a sorted list and then continues in the half that can still contain it." (allowed: step, cloze; 2 cards). Excerpt C1 says the same.

Expected result:

{"cards":[{"element":"E1","front":"Binary search compares the target with the ___ element of a sorted list.","back":"middle","cardType":"cloze","sources":["C1"]},{"element":"E1","front":"After comparing with the middle element, where does binary search continue?","back":"In the half of the list that can still contain the target.","cardType":"step","sources":["C1"]}]}
