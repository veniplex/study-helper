# UnitFrame

Fixed shell for AI-generated interactive learning units, so every unit looks and works the same.

- `bp-unit` always has, in this order: `bp-unit__head` (Badge and step count), `bp-unit__title`, `bp-unit__text` (one or two sentences), `bp-unit__stage`, a SourcePill, one block button.
- The AI only fills the stage, and only with existing parts: Slider, `bp-meter` rows, QuizOption, Chip rows, TextField. It never writes new CSS.
- A unit has two to five steps and ends with a check question.
