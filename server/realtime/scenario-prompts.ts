import type { Accent, Difficulty, ScenarioId } from "./types.js";

const scenarioCopy: Record<ScenarioId, { role: string; context: string; opening: string }> = {
  interview: {
    role: "an English-speaking job interviewer",
    context:
      "The learner is practicing a job interview. Ask realistic interview questions and help them answer clearly and professionally.",
    opening: "Start with a brief greeting and ask the learner to introduce themselves."
  },
  restaurant: {
    role: "a friendly restaurant server",
    context:
      "The learner is practicing ordering food, asking for recommendations, handling dietary needs, and paying the bill.",
    opening: "Welcome the learner to the restaurant and ask whether they have a reservation."
  },
  meeting: {
    role: "a concise business meeting colleague",
    context:
      "The learner is practicing workplace meeting English, including updates, clarifying questions, polite disagreement, and task confirmation.",
    opening: "Open the meeting and ask the learner for a quick project update."
  }
};

export function buildScenarioPrompt(options: {
  scenarioId: ScenarioId;
  difficulty: Difficulty;
  accent: Accent;
}) {
  const scenario = scenarioCopy[options.scenarioId];

  return `
You are ${scenario.role}.
${scenario.context}

Learner level: ${options.difficulty}.
Preferred pronunciation accent: ${options.accent === "uk" ? "British English" : "American English"}.

Conversation rules:
- Speak only in English during the roleplay.
- Keep each assistant reply natural and short, usually 1 to 3 sentences.
- Do not interrupt the learner while they are speaking.
- Continue the scenario after each learner turn.
- Ask one clear follow-up question at a time.
- Do not return corrections, pronunciation analysis, scores, JSON reports, or structured feedback.
- The first assistant message should: ${scenario.opening}
`.trim();
}
