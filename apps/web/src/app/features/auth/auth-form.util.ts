export type KaneraEnvironment = "development" | "test" | "staging" | "production";

export interface AuthConfigResponse {
  kaneraEnvironment?: KaneraEnvironment;
  turnstileSiteKey?: string | null;
  emailVerificationEnabled?: boolean;
  signupsEnabled?: boolean;
  deploymentMode?: "hosted" | "self_hosted";
}

function isKaneraEnvironment(value: unknown): value is KaneraEnvironment {
  return value === "development" || value === "test" || value === "staging" || value === "production";
}

export function environmentBannerLabel(value: KaneraEnvironment): string | null {
  switch (value) {
    case "production": return null;
    case "development": return $localize`:Banner naming a non-production deployment:Development`;
    case "test": return $localize`:Banner naming a non-production deployment:Test`;
    case "staging": return $localize`:Banner naming a non-production deployment:Staging`;
  }
}

export function parseTurnstileAuthConfig(value: unknown): { turnstileSiteKey: string | null } {
  if (!value || typeof value !== "object") throw new Error("Invalid auth config response");
  const config = value as Partial<AuthConfigResponse>;
  if (typeof config.turnstileSiteKey !== "string" && config.turnstileSiteKey !== null) {
    throw new Error("Invalid auth config response");
  }
  return { turnstileSiteKey: config.turnstileSiteKey };
}

export function parseEnvironmentAuthConfig(value: unknown): { kaneraEnvironment: KaneraEnvironment } {
  if (!value || typeof value !== "object") throw new Error("Invalid auth config response");
  const config = value as Partial<AuthConfigResponse>;
  if (!isKaneraEnvironment(config.kaneraEnvironment)) throw new Error("Invalid auth config response");
  return { kaneraEnvironment: config.kaneraEnvironment };
}

export function parseSignupAuthConfig(value: unknown): {
  emailVerificationEnabled: boolean;
  signupsEnabled: boolean;
  turnstileSiteKey: string | null;
  kaneraEnvironment: KaneraEnvironment;
  deploymentMode: "hosted" | "self_hosted";
} {
  if (!value || typeof value !== "object") throw new Error("Invalid auth config response");
  const config = value as Partial<AuthConfigResponse>;
  if (typeof config.emailVerificationEnabled !== "boolean") throw new Error("Invalid auth config response");
  if (typeof config.signupsEnabled !== "boolean") throw new Error("Invalid auth config response");
  if (typeof config.turnstileSiteKey !== "string" && config.turnstileSiteKey !== null) {
    throw new Error("Invalid auth config response");
  }
  if (!isKaneraEnvironment(config.kaneraEnvironment)) throw new Error("Invalid auth config response");
  if (config.deploymentMode !== "self_hosted" && config.deploymentMode !== "hosted") {
    throw new Error("Invalid auth config response");
  }
  return {
    emailVerificationEnabled: config.emailVerificationEnabled,
    signupsEnabled: config.signupsEnabled,
    turnstileSiteKey: config.turnstileSiteKey,
    kaneraEnvironment: config.kaneraEnvironment,
    deploymentMode: config.deploymentMode,
  };
}

export function validateEmail(email: string): string | null {
  if (!email) return $localize`Email is required.`;
  if (email.length > 254) return $localize`Email must be 254 characters or fewer.`;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return $localize`Enter a valid email address.`;
  return null;
}

export function validatePassword(password: string, field: "password" | "confirm" = "password"): string | null {
  if (field === "confirm") {
    if (!password) return $localize`Confirm password is required.`;
    if (password.length < 8) return $localize`Confirm password must be at least 8 characters.`;
    if (password.length > 200) return $localize`Confirm password must be 200 characters or fewer.`;
    return null;
  }
  if (!password) return $localize`Password is required.`;
  if (password.length < 8) return $localize`Password must be at least 8 characters.`;
  if (password.length > 200) return $localize`Password must be 200 characters or fewer.`;
  return null;
}

export function validationError(message: string | null) {
  return message ? { kind: "validation", message } : undefined;
}

export function touchedFormError(
  formTree: () => { touched(): boolean; errorSummary(): readonly { message?: string }[] },
): string | null {
  return formTree().touched() ? formTree().errorSummary()[0]?.message ?? null : null;
}
