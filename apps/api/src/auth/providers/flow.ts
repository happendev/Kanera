import type { dto } from "@kanera/shared";
import type { ProviderProfile } from "./adapters.js";

/** What the callback resolved, stored server-side until the web app redeems the handoff. */
export type FlowResult =
  // `ssoClientId`: the organisation whose IdP signed in, for organisation SSO attempts.
  | { step: "sign_in"; userId: string; ssoClientId?: string }
  | { step: "email_code"; userId: string | null; profile: ProviderProfile & { email: string } }
  // `sso`: an organisation SSO sign-up, which joins that organisation (by invitation or automatically).
  | { step: "signup"; profile: ProviderProfile & { email: string }; sso?: { clientId: string; connectionId: string } }
  | { step: "linked" };

export class ProviderFlowError extends Error {
  constructor(public readonly reason: dto.ProviderSignInError) {
    super(reason);
  }
}
