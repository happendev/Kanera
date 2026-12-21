import { common, createLowlight } from "lowlight";

/**
 * Lazily imported by `code-highlight.ts`. Only lowlight's `common` set (about 35 languages) is
 * registered: the full set is several times larger and covers languages cards rarely contain.
 */
export const lowlight = createLowlight(common);
