import { dto } from "@kanera/shared";
import type { FastifyInstance } from "fastify";
import { addSsoDomain, assertSsoAdmin, deleteSsoConnection, loadSsoSettings, removeSsoDomain, resetSsoLink, saveSsoConnection, verifySsoDomain } from "./settings.js";

/**
 * Organisation SSO settings (Settings → Security). Admin-only; no realtime events, because only the
 * settings page shows them and it reloads them on open.
 */
export async function ssoRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/clients/me/sso", async (req) => {
    assertSsoAdmin(req.auth);
    return loadSsoSettings(req.auth);
  });

  app.put("/clients/me/sso", async (req) => {
    const body = dto.ssoConnectionBody.parse(req.body);
    assertSsoAdmin(req.auth);
    return saveSsoConnection({ auth: req.auth, body });
  });

  app.delete("/clients/me/sso", async (req) => {
    assertSsoAdmin(req.auth);
    return deleteSsoConnection({ auth: req.auth });
  });

  app.post("/clients/me/sso/reset-link", async (req) => {
    const body = dto.ssoResetLinkBody.parse(req.body);
    assertSsoAdmin(req.auth);
    return resetSsoLink({ auth: req.auth, body });
  });

  app.post("/clients/me/sso/domains", async (req) => {
    const body = dto.ssoDomainBody.parse(req.body);
    assertSsoAdmin(req.auth);
    return addSsoDomain({ auth: req.auth, body });
  });

  app.post("/clients/me/sso/domains/:domainId/verify", async (req) => {
    const { domainId } = dto.ssoDomainParams.parse(req.params);
    assertSsoAdmin(req.auth);
    return verifySsoDomain({ auth: req.auth, domainId });
  });

  app.delete("/clients/me/sso/domains/:domainId", async (req) => {
    const { domainId } = dto.ssoDomainParams.parse(req.params);
    assertSsoAdmin(req.auth);
    return removeSsoDomain({ auth: req.auth, domainId });
  });
}
