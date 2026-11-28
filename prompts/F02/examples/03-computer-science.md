Input sample: chunks C1 to C7 from a programming course. C1 to C3 introduce recursion with a factorial and a Fibonacci example. C4 and C5 compare recursion with iteration. C6 and C7 cover sorting with merge sort and quicksort.

Expected result:

{"topics":[
{"key":"t1","title":"Recursion","summary":"Functions that call themselves, base case and recursive case, with worked examples.","parentKey":null,"prerequisiteKeys":[],"weight":8,"chunks":["C1","C2","C3","C4","C5"],"thin":false},
{"key":"t2","title":"Recursion versus iteration","summary":"When a recursive solution can be rewritten as a loop and what each costs.","parentKey":"t1","prerequisiteKeys":[],"weight":4,"chunks":["C4","C5"],"thin":false},
{"key":"t3","title":"Divide-and-conquer sorting","summary":"Merge sort and quicksort and how they split the problem.","parentKey":null,"prerequisiteKeys":["t1"],"weight":7,"chunks":["C6","C7"],"thin":false}
]}
