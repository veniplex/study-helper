Input sample: chunk C1 says: "A contract comes into being through two matching declarations of intent: an offer and its acceptance. The acceptance must reach the offeror within the period set in the offer."

Expected result:

{"elements":[
{"type":"procedure","title":"Formation of a contract","statement":"A contract comes into being through two matching declarations of intent: an offer and its acceptance.","details":{"steps":["offer","acceptance"]},"prerequisiteTitles":[],"difficulty":2,"sources":[{"chunk":"C1","quote":"two matching declarations of intent: an offer and its acceptance"}]},
{"type":"fact","title":"Period for acceptance","statement":"The acceptance must reach the offeror within the period set in the offer.","details":{},"prerequisiteTitles":["Formation of a contract"],"difficulty":2,"sources":[{"chunk":"C1","quote":""}]}
]}
