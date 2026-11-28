import type { LufUnit } from "../types"

/** case_walkthrough, law (German): is a sales contract concluded? Uses show_if branching. */
export const contractUnit: LufUnit = {
  luf_version: "1.0",
  id: "u_law_k1",
  course_id: "c_law1",
  topic_id: "t_vertrag",
  knowledge_element_ids: ["ke_vertrag"],
  pattern: "case_walkthrough",
  title: "Kaufvertrag: Angebot und Annahme",
  goal: "Prüfe, ob ein Kaufvertrag zustande gekommen ist.",
  estimated_minutes: 7,
  language: "de",
  steps: [
    {
      id: "s1",
      kind: "intro",
      title: "Der Fall",
      blocks: [
        {
          id: "b1",
          type: "text",
          md: "Anna zeigt Ben im Laden ein gebrauchtes Fahrrad und sagt: „Das Rad kostet 300 €, wenn du es heute mitnimmst.“ Ben antwortet: „Einverstanden, ich nehme es.“",
        },
        {
          id: "b2",
          type: "callout",
          tone: "info",
          md: "Ein Vertrag kommt durch zwei übereinstimmende Willenserklärungen zustande: **Angebot** und **Annahme**.",
        },
      ],
    },
    {
      id: "s2",
      kind: "practice",
      title: "Das Prüfungsschema",
      blocks: [
        {
          id: "b3",
          type: "order",
          prompt: "Bringe die Prüfungsschritte in die richtige Reihenfolge.",
          items: [
            { id: "o2", text: "Annahme prüfen" },
            { id: "o3", text: "Ergebnis formulieren" },
            { id: "o1", text: "Angebot prüfen" },
          ],
          correct_order: ["o1", "o2", "o3"],
          feedback: { correct: "Erst das Angebot, dann die Annahme, am Ende das Ergebnis.", wrong: "Die Annahme setzt ein Angebot voraus." },
          knowledge_element_id: "ke_vertrag",
          level: "understand",
        },
        {
          id: "c1",
          type: "choice",
          prompt: "Ist Annas Aussage ein Angebot?",
          options: [
            { id: "yes", text: "Ja, sie nennt Ware und Preis" },
            { id: "no", text: "Nein, es ist nur eine Auskunft" },
          ],
          correct: ["yes"],
          feedback: {
            correct: "Ware, Preis und Bindungswille sind erkennbar.",
            wrong: "Anna nennt den Gegenstand und den Preis und will sich binden.",
            hints: ["Welche Angaben braucht ein Angebot mindestens?"],
          },
          knowledge_element_id: "ke_vertrag",
          level: "apply",
        },
      ],
    },
    {
      id: "s3",
      kind: "practice",
      title: "Die Annahme",
      blocks: [
        {
          id: "c2",
          type: "choice",
          show_if: 'answer("c1") == "yes"',
          prompt: "Hat Ben das Angebot angenommen?",
          options: [
            { id: "accept", text: "Ja, „Einverstanden“ ist die Annahme" },
            { id: "reject", text: "Nein, er hat noch nicht reagiert" },
          ],
          correct: ["accept"],
          feedback: { correct: "Ben stimmt dem Angebot ohne Änderung zu.", wrong: "Lies Bens Antwort noch einmal." },
          knowledge_element_id: "ke_vertrag",
          level: "apply",
        },
        {
          id: "c3",
          type: "choice",
          show_if: 'answer("c1") == "no"',
          prompt: "Was fehlt dann für einen Vertrag?",
          options: [
            { id: "offer", text: "Ein Angebot" },
            { id: "form", text: "Eine schriftliche Urkunde" },
          ],
          correct: ["offer"],
          feedback: { correct: "Ohne Angebot kann nichts angenommen werden.", wrong: "Der Kaufvertrag ist formfrei." },
          knowledge_element_id: "ke_vertrag",
          level: "apply",
        },
        {
          id: "b4",
          type: "state_text",
          cases: [
            { when: 'correct("c2")', md: "Beide Willenserklärungen liegen vor: Ein Kaufvertrag über das Fahrrad ist zustande gekommen." },
            { when: 'not correct("c2")', md: "Prüfe noch einmal, ob „Einverstanden“ eine Zustimmung zum genannten Angebot ist." },
          ],
        },
      ],
    },
    {
      id: "s4",
      kind: "reflect",
      title: "Begründen",
      blocks: [
        {
          id: "b5",
          type: "long_answer",
          prompt: "Begründe in wenigen Sätzen, warum ein Kaufvertrag zustande gekommen ist.",
          rubric: [
            { id: "r1", text: "Nennt das Angebot (Ware und Preis)", points: 1 },
            { id: "r2", text: "Nennt die Annahme („Einverstanden“)", points: 1 },
            { id: "r3", text: "Folgert: übereinstimmende Willenserklärungen ergeben einen Vertrag", points: 2 },
          ],
          structure_hint: "Obersatz, Voraussetzungen, Subsumtion, Ergebnis",
          max_chars: 800,
          knowledge_element_id: "ke_vertrag",
          level: "evaluate",
        },
        {
          id: "b6",
          type: "self_explain",
          prompt: "Warum reicht ein bloßes „Ich überlege es mir“ nicht als Annahme?",
          rubric: [{ id: "r1", text: "Eine Annahme muss dem Angebot vorbehaltlos zustimmen", points: 1 }],
        },
      ],
    },
    {
      id: "s5",
      kind: "check",
      title: "Prüfe dich",
      blocks: [
        {
          id: "b7",
          type: "choice",
          prompt: "Welche beiden Erklärungen bilden zusammen den Vertrag?",
          options: [
            { id: "a", text: "Angebot und Annahme" },
            { id: "b", text: "Mahnung und Zahlung" },
            { id: "c", text: "Anfrage und Auskunft" },
          ],
          correct: ["a"],
          feedback: { correct: "Angebot und Annahme sind übereinstimmende Willenserklärungen.", wrong: "Zwei Willenserklärungen müssen sich decken." },
          knowledge_element_id: "ke_vertrag",
          level: "remember",
        },
      ],
    },
  ],
  sources: [{ chunk_id: "ch_law_31", material_id: "m_law1", locator: "Skript, Kapitel 2" }],
}
