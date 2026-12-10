import { describe, expect, it } from "vitest";
import { agentIconClass } from "./agent-icon.pipe";

// agentName is free text from many clients, so the matching is where a wrong or missing brand mark
// would come from; E2E only ever sees the seed's agent names.
describe("agentIconClass", () => {
  it("maps known agents to their brand marks", () => {
    expect(agentIconClass("Claude Code")).toBe("ti-brand-claude");
    expect(agentIconClass("claude.ai")).toBe("ti-brand-claude");
    expect(agentIconClass("Codex")).toBe("ti-brand-openai");
    expect(agentIconClass("ChatGPT")).toBe("ti-brand-openai");
    expect(agentIconClass("GPT-5 agent")).toBe("ti-brand-openai");
    expect(agentIconClass("Antigravity")).toBe("ti-brand-google-gemini");
    expect(agentIconClass("Gemini CLI")).toBe("ti-brand-google-gemini");
  });

  it("falls back to the generic AI mark", () => {
    expect(agentIconClass(null)).toBe("ti-sparkles");
    expect(agentIconClass("")).toBe("ti-sparkles");
    expect(agentIconClass("Cursor")).toBe("ti-sparkles");
    // "gpt" only counts at a word start, so unrelated names don't pick up the OpenAI mark.
    expect(agentIconClass("Cryptographer")).toBe("ti-sparkles");
  });
});
