import { Pipe, type PipeTransform } from "@angular/core";

// agentName is free text: the OAuth client's self-reported name ("Claude Code", "Codex", "Antigravity")
// or what the agent passed when starting a run. Match on well-known product words and fall back to the
// generic AI mark for anything unrecognised. Tabler has no Antigravity mark, so it shares Gemini's.
const AGENT_ICONS: readonly (readonly [RegExp, string])[] = [
  [/claude|anthropic/i, "ti-brand-claude"],
  [/openai|codex|chatgpt|\bgpt/i, "ti-brand-openai"],
  [/antigravity|gemini/i, "ti-brand-google-gemini"],
];

export function agentIconClass(agentName: string | null | undefined): string {
  if (agentName) {
    for (const [pattern, icon] of AGENT_ICONS) if (pattern.test(agentName)) return icon;
  }
  return "ti-sparkles";
}

/** Tabler icon class (without the base `ti`) for an AI agent's name. */
@Pipe({ name: "agentIcon" })
export class AgentIconPipe implements PipeTransform {
  transform(agentName: string | null | undefined): string {
    return agentIconClass(agentName);
  }
}
