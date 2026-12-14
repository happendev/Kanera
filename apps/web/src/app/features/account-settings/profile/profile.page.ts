import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, viewChild } from "@angular/core";
import type { ElementRef, OnDestroy, OnInit } from "@angular/core";
import type { Locale } from "@kanera/shared/locales";
import { ApiClient, ApiError } from "../../../core/api/api.client";
import { extractErrorMessage } from "../../../core/api/api-error.util";
import { AuthService } from "../../../core/auth/auth.service";
import { UnsavedWorkService } from "../../../core/browser/unsaved-work.service";
import { CookieConsentService } from "../../../core/consent/cookie-consent.service";
import { appLocale, applyLocale } from "../../../core/i18n/locale";
import { DensityService } from "../../../core/theme/density.service";
import { ThemeService, type Accent, type Theme } from "../../../core/theme/theme.service";
import { AutosaveStatusComponent } from "../../../shared/autosave-status.component";
import { AutosaveTracker } from "../../../shared/autosave-tracker";
import { AvatarComponent } from "../../../shared/avatar.component";
import { LanguageMenuComponent } from "../../../shared/language-menu.component";
import { ThemePickerComponent } from "../../../shared/theme-picker.component";
import { ToastService } from "../../../shared/toast.service";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { AccountSettingsContext, extractAccountSettingsError } from "../account-settings.context";

type AuthConfigResponse = {
  emailVerificationEnabled: boolean;
};

@Component({
  selector: "k-account-settings-profile",
  standalone: true,
  imports: [AutosaveStatusComponent, AvatarComponent, LanguageMenuComponent, ThemePickerComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./profile.page.html",
})
export class AccountSettingsProfilePage implements OnInit, OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly unsavedWork = inject(UnsavedWorkService);
  protected readonly consent = inject(CookieConsentService);
  protected readonly ctx = inject(AccountSettingsContext);
  readonly theme = inject(ThemeService);
  // Theme-scoped, not the full vocabulary: the Blue/Green slot shows only the one this theme offers.
  readonly accentOptions = this.theme.accentOptions;
  /** Name of the selected accent, spelled out once beside the row of dots. */
  readonly accentLabel = computed(() => this.accentOptions().find((option) => option.value === this.theme.accent())?.label ?? "");
  readonly density = inject(DensityService);

  readonly displayName = signal("");
  /** The display name saves on blur/Enter; the chip fed by this is the only confirmation. */
  readonly nameAutosave = new AutosaveTracker(inject(DestroyRef));
  readonly nameError = signal<string | null>(null);
  // What this page is rendering in; the account value can only differ for a moment before reload.
  readonly activeLocale = appLocale();
  readonly localeSaving = signal(false);
  readonly localeError = signal<string | null>(null);

  readonly email = signal("");
  readonly emailVerificationEnabled = signal(false);
  readonly emailSaving = signal(false);
  readonly emailError = signal<string | null>(null);
  // Email changes are verified: "idle" shows the address field; after a code is sent we
  // switch to "code" to collect it. The change only applies once the code is confirmed.
  readonly emailStep = signal<"idle" | "code">("idle");
  readonly emailCode = signal("");

  private readonly unsavedSource = Symbol("account-settings-profile");
  private readonly avatarCanvasEl = viewChild<ElementRef<HTMLCanvasElement>>("avatarCanvas");

  protected readonly avatarUploading = signal(false);
  protected readonly avatarError = signal<string | null>(null);
  protected readonly avatarCropSrc = signal<string | null>(null);
  protected readonly avatarCropFileName = signal("avatar.jpg");
  protected readonly avatarZoom = signal(1);
  protected readonly avatarOffsetX = signal(0);
  protected readonly avatarOffsetY = signal(0);
  protected readonly avatarDragging = signal(false);
  private canvas: HTMLCanvasElement | null = null;
  private avatarImage: HTMLImageElement | null = null;
  private dragStart: { x: number; y: number; offsetX: number; offsetY: number } | null = null;

  constructor() {
    this.ctx.selectedTab.set("profile");
    effect(() => {
      this.canvas = this.avatarCanvasEl()?.nativeElement ?? null;
      if (this.canvas) requestAnimationFrame(() => this.drawAvatarCrop());
    });
    effect((onCleanup) => {
      const user = this.ctx.user();
      const nameDirty = Boolean(user) && this.displayName().trim() !== "" && this.displayName().trim() !== user?.displayName;
      this.unsavedWork.setDirty(this.unsavedSource, nameDirty);
      onCleanup(() => this.unsavedWork.setDirty(this.unsavedSource, false));
    });
  }

  ngOnInit(): void {
    const u = this.ctx.user();
    if (u) {
      this.displayName.set(u.displayName);
      this.email.set(u.email);
    }
    void this.loadAuthConfig();
  }

  ngOnDestroy(): void {
    this.cancelAvatarCrop();
  }

  private async loadAuthConfig(): Promise<void> {
    try {
      const config = await this.api.get<AuthConfigResponse>("/auth/config");
      this.emailVerificationEnabled.set(config.emailVerificationEnabled);
    } catch {
      this.emailVerificationEnabled.set(false);
    }
  }

  setAccent(accent: Accent): void {
    this.theme.setAccent(accent);
  }

  setTheme(theme: Theme): void {
    this.theme.setTheme(theme);
  }

  /** Runs on blur and Enter. An emptied field is restored rather than saved, since a blank name is invalid. */
  async saveDisplayName(): Promise<void> {
    const next = this.displayName().trim();
    const current = this.ctx.user();
    if (!current) return;
    if (!next) {
      this.displayName.set(current.displayName);
      return;
    }
    if (next === current.displayName) return;
    this.nameError.set(null);
    try {
      await this.nameAutosave.track(() => this.api.patch("/auth/me", { displayName: next }));
      this.auth.updateUser((u) => ({ ...u, displayName: next }));
    } catch (err) {
      this.nameError.set(extractAccountSettingsError(err));
    }
  }

  async setLocale(next: Locale): Promise<void> {
    if (next === (this.ctx.user()?.locale ?? appLocale())) return;
    this.localeSaving.set(true);
    this.localeError.set(null);
    try {
      await this.api.patch("/auth/me", { locale: next });
      this.auth.updateUser((user) => ({ ...user, locale: next }));
      // Messages are resolved when the app first runs, so the new language needs a fresh load.
      applyLocale(next);
    } catch (err) {
      this.localeError.set(extractAccountSettingsError(err));
      this.localeSaving.set(false);
    }
  }

  // Step 1: email a verification code to the new address. We never write the new email
  // until the user proves they control it (step 2).
  async requestEmailChange(): Promise<void> {
    const next = this.email().trim();
    const current = this.ctx.user();
    if (!current || !next || next === current.email) return;
    this.emailSaving.set(true);
    this.emailError.set(null);
    try {
      if (!this.emailVerificationEnabled()) {
        await this.api.post("/auth/me/email", { email: next });
        this.auth.updateUser((u) => ({ ...u, email: next }));
        this.toasts.success($localize`Email address updated.`);
        return;
      }
      await this.api.post("/auth/me/email/request-verification", { email: next });
      this.emailCode.set("");
      this.emailStep.set("code");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        this.emailError.set($localize`That email address is already registered.`);
      } else {
        this.emailError.set(extractAccountSettingsError(err));
      }
    } finally {
      this.emailSaving.set(false);
    }
  }

  // Step 2: confirm the code and apply the change.
  async confirmEmailChange(): Promise<void> {
    const next = this.email().trim();
    const code = this.emailCode().trim();
    if (!next || !/^\d{6}$/.test(code)) {
      this.emailError.set($localize`Enter the 6-digit code from your email.`);
      return;
    }
    this.emailSaving.set(true);
    this.emailError.set(null);
    try {
      await this.api.post("/auth/me/email", { email: next, code });
      this.auth.updateUser((u) => ({ ...u, email: next }));
      this.emailStep.set("idle");
      this.emailCode.set("");
      this.toasts.success($localize`Email address updated.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        this.emailError.set($localize`That email address is already registered.`);
      } else {
        this.emailError.set(extractAccountSettingsError(err));
      }
    } finally {
      this.emailSaving.set(false);
    }
  }

  cancelEmailChange(): void {
    this.emailStep.set("idle");
    this.emailCode.set("");
    this.emailError.set(null);
    // Reset the field back to the current address so an abandoned change doesn't linger.
    this.email.set(this.ctx.user()?.email ?? "");
  }

  protected async selectAvatar(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    this.avatarError.set(null);
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      this.avatarError.set($localize`Use a PNG, JPEG, or WEBP image.`);
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      this.avatarError.set($localize`Choose an image 6MB or smaller before cropping.`);
      return;
    }

    if (this.avatarCropSrc()) URL.revokeObjectURL(this.avatarCropSrc()!);
    const url = URL.createObjectURL(file);
    this.avatarCropFileName.set(file.name.replace(/\.[^.]+$/, ".jpg") || "avatar.jpg");
    this.avatarCropSrc.set(url);
    this.avatarZoom.set(1);
    this.avatarOffsetX.set(0);
    this.avatarOffsetY.set(0);

    const image = new Image();
    image.onload = () => {
      this.avatarImage = image;
      this.fitAvatarToCircle();
      requestAnimationFrame(() => this.drawAvatarCrop());
    };
    image.src = url;
  }

  protected setAvatarZoom(value: string | number) {
    this.avatarZoom.set(Number(value));
    this.clampAvatarOffset();
    this.drawAvatarCrop();
  }

  protected startAvatarDrag(e: PointerEvent) {
    if (!this.avatarCropSrc() || !this.canvas) return;
    this.canvas.setPointerCapture(e.pointerId);
    this.avatarDragging.set(true);
    this.dragStart = { x: e.clientX, y: e.clientY, offsetX: this.avatarOffsetX(), offsetY: this.avatarOffsetY() };
  }

  protected dragAvatar(e: PointerEvent) {
    if (!this.dragStart) return;
    this.avatarOffsetX.set(this.dragStart.offsetX + e.clientX - this.dragStart.x);
    this.avatarOffsetY.set(this.dragStart.offsetY + e.clientY - this.dragStart.y);
    this.clampAvatarOffset();
    this.drawAvatarCrop();
  }

  protected endAvatarDrag() {
    this.avatarDragging.set(false);
    this.dragStart = null;
  }

  protected cancelAvatarCrop() {
    if (this.avatarCropSrc()) URL.revokeObjectURL(this.avatarCropSrc()!);
    this.avatarCropSrc.set(null);
    this.avatarImage = null;
    this.dragStart = null;
  }

  protected async uploadAvatarCrop() {
    const canvas = this.canvas;
    if (!canvas || !this.avatarImage) return;
    this.avatarError.set(null);
    this.avatarUploading.set(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.75));
      if (!blob) throw new Error($localize`Could not prepare image.`);
      if (blob.size > 2 * 1024 * 1024) throw new Error($localize`Cropped avatar must be 2MB or smaller.`);
      const form = new FormData();
      form.append("file", blob, this.avatarCropFileName());
      const updated = await this.api.request<{ avatarUrl: string | null }>("/auth/me/avatar", { method: "POST", body: form });
      this.auth.updateUser((u) => ({ ...u, avatarUrl: updated.avatarUrl }));
      this.cancelAvatarCrop();
    } catch (err) {
      this.avatarError.set(extractErrorMessage(err));
    } finally {
      this.avatarUploading.set(false);
    }
  }

  protected async deleteAvatar() {
    this.avatarError.set(null);
    this.avatarUploading.set(true);
    try {
      const updated = await this.api.delete<{ avatarUrl: string | null }>("/auth/me/avatar");
      this.auth.updateUser((u) => ({ ...u, avatarUrl: updated.avatarUrl }));
      this.cancelAvatarCrop();
    } catch (err) {
      this.avatarError.set(extractErrorMessage(err));
    } finally {
      this.avatarUploading.set(false);
    }
  }

  private fitAvatarToCircle() {
    if (!this.avatarImage) return;
    this.avatarZoom.set(1);
    this.clampAvatarOffset();
  }

  private avatarBaseScale() {
    if (!this.avatarImage) return 1;
    return Math.max(320 / this.avatarImage.width, 320 / this.avatarImage.height);
  }

  private clampAvatarOffset() {
    if (!this.avatarImage) return;
    // Zoom is relative to the fitted cover size, not source pixels. Large phone photos
    // should start fully usable at the minimum zoom instead of appearing over-cropped.
    const scale = this.avatarBaseScale() * this.avatarZoom();
    const width = this.avatarImage.width * scale;
    const height = this.avatarImage.height * scale;
    this.avatarOffsetX.set(Math.max((320 - width) / 2, Math.min((width - 320) / 2, this.avatarOffsetX())));
    this.avatarOffsetY.set(Math.max((320 - height) / 2, Math.min((height - 320) / 2, this.avatarOffsetY())));
  }

  private drawAvatarCrop() {
    if (!this.canvas || !this.avatarImage) return;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const size = this.canvas.width;
    const scale = this.avatarBaseScale() * this.avatarZoom();
    const width = this.avatarImage.width * scale;
    const height = this.avatarImage.height * scale;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(this.avatarImage, (size - width) / 2 + this.avatarOffsetX(), (size - height) / 2 + this.avatarOffsetY(), width, height);
    ctx.restore();
  }
}
