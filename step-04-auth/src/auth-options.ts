import type { BetterAuthOptions } from "better-auth";
import type { D1Database } from "@better-auth/core";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";

// Everything Better Auth needs, in one place. It takes its few settings as
// arguments instead of reading the Worker's env itself, so Better Auth's CLI
// (npx auth generate) can load the same plugins in Node to work out the
// database tables, without a Worker running.

export interface AuthSettings {
  /** The Worker's public address, e.g. https://learn-mcp-step-04.alihaider-mcp.workers.dev */
  baseURL: string;
  /** A long random value that signs cookies and the OAuth flow. Never committed. */
  secret: string;
  /** The D1 database for sign-in data (users, sessions, companies, apps). */
  database?: D1Database;
}

// The address of the MCP endpoint. Tokens are issued for this exact address
// (their "audience"), so a token made for another server is refused here.
export const mcpResource = (baseURL: string) => `${baseURL}/mcp`;

export function authOptions(s: AuthSettings) {
  return {
    // Where the Worker lives. Better Auth builds every URL it hands out, and
    // the token issuer, from this.
    baseURL: s.baseURL,
    // The secret that signs session cookies and the signed OAuth query.
    secret: s.secret,
    // Better Auth talks to D1 directly; no extra database library needed.
    database: s.database,
    // The sign-in routes live under /api/auth/* (Better Auth's default).
    basePath: "/api/auth",

    // People sign in with an email and a password (8+ characters by default).
    emailAndPassword: { enabled: true },

    // The jwt() plugin has a /token route for browser sessions. MCP clients
    // get their tokens from /oauth2/token instead, so the extra route is off.
    disabledPaths: ["/token"],

    databaseHooks: {
      session: {
        create: {
          // Runs every time someone signs in (or signs up, which signs them in).
          // 1. If they belong to no company yet (their first sign-in), create
          //    a personal company and make them its admin. So every user
          //    belongs to at least one company.
          // 2. Start the session with a company selected: the first company
          //    they belong to. That company goes into the token when they
          //    connect Claude or ChatGPT.
          before: async (session, ctx) => {
            if (!ctx) return;
            const db = ctx.context.adapter;
            let membership = await db.findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            if (!membership) {
              const user = await db.findOne<{ name: string; email: string }>({
                model: "user",
                where: [{ field: "id", value: session.userId }],
              });
              const now = new Date();
              const company = await db.create<Record<string, unknown>, { id: string }>({
                model: "organization",
                data: {
                  name: `${user?.name || user?.email || "My"}'s company`,
                  // Slugs must be unique, so the user's id is part of it.
                  slug: `personal-${session.userId.toLowerCase()}`,
                  createdAt: now,
                },
              });
              membership = await db.create<Record<string, unknown>, { organizationId: string }>({
                model: "member",
                data: { organizationId: company.id, userId: session.userId, role: "admin", createdAt: now },
              });
            }
            return { data: { ...session, activeOrganizationId: membership.organizationId } };
          },
        },
      },
    },

    plugins: [
      // Companies (tenants), their members and roles. Whoever creates a
      // company becomes its "admin"; people added later are "member".
      organization({ creatorRole: "admin" }),

      // Signs the access tokens as JWTs and publishes the public keys at
      // /api/auth/jwks, so a token can be checked without a database call.
      // disableSettingJwtHeader: don't add a JWT to every session response;
      // only the OAuth flow hands out tokens.
      jwt({ disableSettingJwtHeader: true }),

      // The OAuth 2.1 server for MCP (built on Better Auth's OAuth provider,
      // so we don't add oauthProvider() as well).
      mcp({
        // The MCP endpoint these tokens are for (the token's audience).
        resource: mcpResource(s.baseURL),
        // Our own pages: sign in (or sign up), then approve the app.
        loginPage: "/sign-in",
        consentPage: "/consent",

        // Fallback for apps that don't use Client ID Metadata Documents yet:
        // Dynamic Client Registration (RFC 7591). The 2026-07-28 spec still
        // allows it, but prefers CIMD.
        allowDynamicClientRegistration: true,
        // MCP clients register before anyone has signed in, so registration
        // can't require a login. Anyone can register an app, but an app can
        // still do nothing until a user signs in and approves it.
        allowUnauthenticatedClientRegistration: true,
        // Some clients leave out application_type; work it out from their
        // redirect URIs instead of rejecting them.
        clientRegistrationDefaultApplicationType: "infer",

        // Ties each consent (and so each token) to a company: the user's
        // selected company. shouldRedirect: false means we don't show a
        // "pick a company" page (everyone has one company for now).
        postLogin: {
          page: "/select-company",
          shouldRedirect: () => false,
          consentReferenceId: ({ session }) => {
            const orgId = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!orgId) throw new Error("This account has no company yet.");
            return orgId;
          },
        },
        // Writes that company into the access token as org_id, so the MCP
        // server knows which company a request is for without trusting
        // anything the model sends.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),

      // Client ID Metadata Documents: an app's client_id is a URL to a JSON
      // document that describes it (ChatGPT uses
      // https://chatgpt.com/oauth/client.json). We fetch and check it instead
      // of keeping a registration.
      cimd({
        // How to fetch that document. Better Auth's ready-made fetcher only
        // runs in Node, so we use our own one for Workers (see cimd-fetch.ts).
        fetchClientMetadataResource,
        // Apply the extra rules MCP 2026-07-28 sets for these documents
        // (client_name and redirect_uris are required).
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  } satisfies BetterAuthOptions;
}
