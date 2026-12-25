import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import type { WireCustomFieldOption } from "@kanera/shared/events";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import type { AnyCustomField } from "./board-state";
import { appLocale } from "../../core/i18n/locale";
import { formatDate } from "../../shared/date-format";
import { TooltipDirective } from "../../shared/tooltip.directive";

/**
 * The card face's custom-field row: one icon + value per field the workspace marked "show on card",
 * in the workspace's field order. Lists and custom fields are workspace-scoped, so every board in a
 * workspace shows the same fields here.
 *
 * The field name is never painted (it made every field a full-width row); the tooltip and the
 * accessible name carry it. The card link's accessible name is built from its content, and an
 * aria-label on a descendant is part of that, so "3" is read as "Story points · 3".
 */
@Component({
  selector: "k-card-fields",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (field of visibleFields(); track field.id) {
    <span class="cf-badge" [class.cf-badge--flag]="field.type === 'checkbox'" [kTooltip]="badgeTooltip(field)" [attr.aria-label]="badgeTooltip(field)">
      <i aria-hidden="true" [class]="'ti ti-' + field.icon"></i>
      @switch (field.type) {
      @case ('checkbox') {
      <!-- The badge only renders when checked, so the field name is the value. -->
      <span class="cf-value">{{ field.name }}</span>
      }
      @case ('select') {
      <span class="cf-value">
        @for (option of selectedOptions(field); track option.id) {
        <span class="cf-chip" [class.has-color]="!!option.color" [style.--option-color]="option.color ? 'var(--color-' + option.color + ')' : null">{{ option.label }}</span>
        }
      </span>
      }
      @case ('user') {
      <span class="cf-value cf-count">{{ userCountFor(field.id) }}</span>
      }
      @case ('url') {
      @if (urlFor(field.id); as url) {
      <span class="cf-value">{{ urlText(url) }}</span>
      <a class="cf-url-link" [href]="url" target="_blank" rel="noopener noreferrer" kTooltip="Open link" i18n-kTooltip (click)="$event.stopPropagation()">
        <i aria-hidden="true" class="ti ti-external-link"></i>
      </a>
      }
      }
      @default {
      <span class="cf-value">{{ badgeValueFor(field) }}</span>
      }
      }
    </span>
    }
  `,
  styleUrl: "./card-fields.component.scss",
})
export class CardFieldsComponent {
  readonly fields = input<AnyCustomField[]>([]);
  readonly valuesByField = input<Map<string, CardCustomFieldValue>>(new Map());

  /** Fields to paint: shown on cards and holding a value, in the workspace order the host passes. */
  readonly visibleFields = computed(() => this.fields().filter((field) => field.showOnCard && this.hasBadge(field)));

  private valueFor(fieldId: string): string {
    const v = this.valuesByField().get(fieldId);
    if (v?.valueCheckbox != null) return v.valueCheckbox ? "true" : "false";
    return v?.valueText ?? v?.valueNumber ?? v?.valueDate ?? v?.valueUrl ?? "";
  }

  /** Whether a field has any value worth rendering on the card face. */
  private hasBadge(field: AnyCustomField): boolean {
    const v = this.valuesByField().get(field.id);
    if (field.type === "checkbox") return v?.valueCheckbox === true;
    if (!v) return false;
    switch (field.type) {
      case "select":
        return Boolean(v.valueOptionIds?.length);
      case "user":
        return Boolean(v.valueUserIds?.length);
      default:
        return Boolean(this.valueFor(field.id));
    }
  }

  urlFor(fieldId: string): string | null {
    return this.valuesByField().get(fieldId)?.valueUrl?.trim() || null;
  }

  /** A URL without its scheme and trailing slash: the host leads, so an ellipsis cuts the path, not the site. */
  urlText(url: string): string {
    return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  }

  userCountFor(fieldId: string): number {
    return this.valuesByField().get(fieldId)?.valueUserIds?.length ?? 0;
  }

  /** Selected options for a select field, resolved against the field's options. */
  selectedOptions(field: AnyCustomField): WireCustomFieldOption[] {
    const options = "options" in field ? field.options : [];
    const ids = this.valuesByField().get(field.id)?.valueOptionIds ?? [];
    return ids.map((id) => options.find((o) => o.id === id)).filter((o): o is WireCustomFieldOption => Boolean(o));
  }

  /** The card-face text for a text, number or date field, in the viewer's language. */
  badgeValueFor(field: AnyCustomField): string {
    const value = this.valueFor(field.id);
    if (field.type === "date") return formatDate(value, "short") || value;
    if (field.type === "number" && value !== "" && Number.isFinite(Number(value))) {
      return cachedNumberFormat(appLocale()).format(Number(value));
    }
    return value;
  }

  /** The field name, plus the value wherever the badge can ellipsize it on a narrow tile. */
  badgeTooltip(field: AnyCustomField): string {
    if (field.type === "checkbox") return field.name;
    const value = field.type === "select" ? this.selectedOptions(field).map((option) => option.label).join(", ")
      : field.type === "url" ? this.urlFor(field.id) ?? ""
      : field.type === "user" ? String(this.userCountFor(field.id))
      : this.badgeValueFor(field);
    return value ? `${field.name} · ${value}` : field.name;
  }
}

const cardNumberFormatCache = new Map<string, Intl.NumberFormat>();

function cachedNumberFormat(locale: string): Intl.NumberFormat {
  let formatter = cardNumberFormatCache.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 20 });
    cardNumberFormatCache.set(locale, formatter);
  }
  return formatter;
}
