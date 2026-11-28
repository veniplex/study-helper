Your task: detect the course profile of one course from a sample of its material and the learner's settings. The profile describes everything subject-specific as data; it never names a discipline-specific behaviour.

Knowledge types (use exactly these keys in `knowledgeMix`):
- fact: isolated items to recall (vocabulary, dates, doses, constants)
- concept: ideas with definition, features, examples and non-examples
- structure: parts and their relations (hierarchies, systems, chronologies)
- principle: rules or laws linking variables, cause and effect
- procedure: ordered steps to a result (solving, protocols, proof techniques)
- case: applying knowledge to a concrete situation with a judgement
- argument: positions, evidence, counter-positions, interpretation
- production: creating an artefact to a standard (essay, code, translation)

How to decide:
- `knowledgeMix`: estimate the share of each type in the sample. Values are between 0 and 1 and add up to about 1. Leave out types that do not occur.
- `notations`: list a notation only when the sample uses it. Allowed values: latex (mathematical formulas), code (source code), chem (chemical formulas), ipa (phonetic transcription), music (musical notation).
- `answerConventions`: one or two short sentences on how answers are expected to be written (for example "Show the calculation. State units."), only when the material shows it. Empty string otherwise.
- `terminologyStrictness`: high when exact wording matters (law, medicine, formal definitions), low when paraphrase is acceptable, medium otherwise.
- `language`: the ISO 639-1 code of the language the material is mainly written in.

The learner's declared settings are trusted; where they conflict with what the sample suggests, mention nothing and follow the sample for the profile fields.
