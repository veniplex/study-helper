import type { LufUnit } from "../types"

/** sort_and_classify, languages: the Spanish subjunctive. */
export const subjunctiveUnit: LufUnit = {
  luf_version: "1.0",
  id: "u_es_subj",
  course_id: "c_es2",
  topic_id: "t_subj",
  knowledge_element_ids: ["ke_subj"],
  pattern: "sort_and_classify",
  title: "Subjunctive or indicative?",
  goal: "Choose the right mood after common Spanish triggers.",
  estimated_minutes: 5,
  language: "en",
  steps: [
    {
      id: "s1",
      kind: "intro",
      title: "Two moods",
      blocks: [
        {
          id: "b1",
          type: "text",
          md: "Spanish uses the **indicative** for facts and certainty, and the **subjunctive** for wishes, doubt and emotion.",
        },
        {
          id: "b2",
          type: "table",
          columns: ["Trigger", "Mood", "Example"],
          rows: [
            ["Quiero que", "Subjunctive", "Quiero que vengas."],
            ["Sé que", "Indicative", "Sé que vienes."],
            ["Dudo que", "Subjunctive", "Dudo que sea verdad."],
          ],
        },
      ],
    },
    {
      id: "s2",
      kind: "practice",
      title: "Sort and fill",
      blocks: [
        {
          id: "b3",
          type: "categorize",
          prompt: "Which mood does each sentence use?",
          buckets: [
            { id: "subj", text: "Subjunctive" },
            { id: "ind", text: "Indicative" },
          ],
          items: [
            { id: "i1", text: "Quiero que vengas", bucket: "subj" },
            { id: "i2", text: "Sé que vienes", bucket: "ind" },
            { id: "i3", text: "Dudo que sea verdad", bucket: "subj" },
            { id: "i4", text: "Creo que es verdad", bucket: "ind" },
          ],
          feedback: { correct: "Doubt and wishes take the subjunctive.", wrong: "Ask: is the speaker certain, or wishing and doubting?" },
          knowledge_element_id: "ke_subj",
          level: "understand",
        },
        {
          id: "b4",
          type: "match",
          prompt: "Match each trigger to the idea it expresses.",
          left: [
            { id: "l1", text: "Quiero que" },
            { id: "l2", text: "Dudo que" },
            { id: "l3", text: "Es importante que" },
            { id: "l4", text: "Me alegro de que" },
          ],
          right: [
            { id: "r1", text: "Wish or request" },
            { id: "r2", text: "Doubt" },
            { id: "r3", text: "Judgement" },
            { id: "r4", text: "Emotion" },
          ],
          pairs: [
            { left: "l1", right: "r1" },
            { left: "l2", right: "r2" },
            { left: "l3", right: "r3" },
            { left: "l4", right: "r4" },
          ],
          feedback: { correct: "All four trigger the subjunctive.", wrong: "Each trigger names one kind of idea." },
          knowledge_element_id: "ke_subj",
          level: "remember",
        },
        {
          id: "b5",
          type: "cloze",
          prompt: "Pick the correct verb form.",
          template: "Espero que tú {{g1}} pronto.",
          gaps: { g1: { accept: ["vengas"], options: ["vengas", "vienes", "vienen"] } },
          feedback: { correct: "Esperar que takes the subjunctive.", wrong: "After a wish, use the subjunctive of venir." },
          knowledge_element_id: "ke_subj",
          level: "apply",
        },
      ],
    },
    {
      id: "s3",
      kind: "check",
      title: "Check yourself",
      blocks: [
        {
          id: "b6",
          type: "true_false",
          prompt: "Judge each statement.",
          statements: [
            { id: "t1", text: "\"Creo que\" is followed by the subjunctive.", correct: false },
            { id: "t2", text: "\"Dudo que\" is followed by the subjunctive.", correct: true },
            { id: "t3", text: "\"Ojalá\" is followed by the subjunctive.", correct: true },
          ],
          feedback: { correct: "Doubt and wishes need the subjunctive; belief does not.", wrong: "Sort the triggers into certainty versus wish or doubt." },
          knowledge_element_id: "ke_subj",
          level: "understand",
        },
        {
          id: "b7",
          type: "choice",
          prompt: "Which sentence is correct?",
          options: [
            { id: "a", text: "Es importante que ellos dicen la verdad." },
            { id: "b", text: "Es importante que ellos digan la verdad." },
            { id: "c", text: "Es importante que ellos diciendo la verdad." },
          ],
          correct: ["b"],
          feedback: { correct: "Es importante que is a judgement and takes the subjunctive.", wrong: "A judgement trigger needs the subjunctive form of decir." },
          knowledge_element_id: "ke_subj",
          level: "apply",
        },
      ],
    },
  ],
  sources: [{ chunk_id: "ch_es_12", material_id: "m_es2", locator: "chapter 9, p. 112" }],
}
