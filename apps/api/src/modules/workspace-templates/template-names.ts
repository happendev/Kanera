import type { WorkspaceTemplateOmission } from "@kanera/shared/dto";

type RenamedSection = Extract<WorkspaceTemplateOmission, { kind: "renamed" }>["section"];

const normalizeTemplateName = (name: string) => name.trim().toLocaleLowerCase();

/** Cuts to `max` UTF-16 units without leaving half an emoji, which Postgres refuses to store. */
function cut(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
}

/**
 * Hands out names that are unique within one section, as template content refers to everything by
 * name while the database allows duplicates. A clash gets a number ("Backlog (2)"), names longer
 * than today's limit are cut, and every change is reported so the person saving sees it.
 */
export function uniqueNames(section: RenamedSection, max: number, leftOut: WorkspaceTemplateOmission[]): (raw: string) => string {
  const used = new Set<string>();
  return (raw) => {
    const base = cut(raw.trim(), max) || "Untitled";
    let name = base;
    for (let copy = 2; used.has(normalizeTemplateName(name)); copy++) {
      const suffix = ` (${copy})`;
      name = `${cut(base, max - suffix.length)}${suffix}`;
    }
    used.add(normalizeTemplateName(name));
    if (name !== raw.trim()) leftOut.push({ kind: "renamed", section, from: raw, to: name });
    return name;
  };
}
