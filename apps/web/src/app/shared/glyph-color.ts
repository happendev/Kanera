import { Pipe, type PipeTransform } from "@angular/core";

/**
 * The colour for a board, list, workspace or note icon drawn in its own identity hue: the
 * contrast-checked action tone where the theme has one (every hue in the light themes, the dimmer
 * hues in the dark ones), else the identity colour. The raw `--color-*` tokens are swatch tones;
 * amber and green icons sat near 2:1 on Light and Paper. Dots, washes and fills keep the raw token.
 */
export function glyphColor(token: string): string;
export function glyphColor(token: string | null | undefined): string | null;
export function glyphColor(token: string | null | undefined): string | null {
  return token ? `var(--color-${token}-accent, var(--color-${token}))` : null;
}

@Pipe({ name: "glyphColor" })
export class GlyphColorPipe implements PipeTransform {
  transform(token: string | null | undefined): string | null {
    return glyphColor(token);
  }
}
