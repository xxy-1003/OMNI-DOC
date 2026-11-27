/**
 * Owner identity (design 16.3.1, NR15.1, NR15.4, NR15.25).
 *
 * Routes, storage and the AI gateway depend only on OwnerIdentity. They never import the auth
 * library, read a cookie or look at an email. Swapping the auth library changes only the hosted
 * resolver below.
 *
 * Local and sandbox mode: every request is the implicit owner. Behaviour is unchanged.
 * Hosted mode: the owner is the signed-in account, or null.
 *
 * This file imports nothing from ./auth at run time, so local and sandbox start-up still never
 * load the SQLite driver. The hosted dependencies (the session reader and isAccountId) are
 * injected.
 */
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import type { Request } from "express";

export interface OwnerIdentity {
  /** Opaque owner key. The account id when hosted, "local" otherwise. Never an email. */
  ownerId: string;
  /** The account id when hosted, null for the implicit local owner. */
  accountId: string | null;
  /** True when the email address is verified. Always true for the implicit owner. */
  verified: boolean;
  /** True for the single implicit local owner (no accounts). */
  implicit: boolean;
}

export interface OwnerResolver {
  /** The owner of a request, or null when nobody is signed in. Never throws for "not signed in". */
  resolveOwner(req: Pick<Request, "headers">, res?: Pick<ServerResponse, "appendHeader">): Promise<OwnerIdentity | null>;
}

export const LOCAL_OWNER: Readonly<OwnerIdentity> = Object.freeze({
  ownerId: "local",
  accountId: null,
  verified: true,
  implicit: true,
});

/** What the resolver needs from the auth module (a subset of auth.ts SessionInfo). */
export interface HostedSession {
  accountId: string;
  emailVerified: boolean;
}

export interface HostedResolverDeps {
  getSessionForRequest(
    req: { headers: IncomingHttpHeaders },
    res?: Pick<ServerResponse, "appendHeader">,
  ): Promise<HostedSession | null>;
  /** accountStore.isAccountId, injected so this module does not load the SQLite driver. */
  isAccountId(value: unknown): value is string;
}

export type OwnerResolverDeps = HostedResolverDeps | undefined;

export function createOwnerResolver(mode: "local" | "hosted", deps?: OwnerResolverDeps): OwnerResolver {
  if (mode !== "hosted") {
    return { resolveOwner: async () => ({ ...LOCAL_OWNER }) };
  }
  if (!deps) throw new Error("The hosted owner resolver needs the session reader.");
  return {
    async resolveOwner(req, res) {
      const session = await deps.getSessionForRequest(req, res);
      if (!session) return null;
      // Fail closed: a session without a well-formed account id is not an identity.
      if (!deps.isAccountId(session.accountId)) return null;
      return {
        ownerId: session.accountId,
        accountId: session.accountId,
        verified: session.emailVerified === true,
        implicit: false,
      };
    },
  };
}

declare module "express-serve-static-core" {
  interface Request {
    /** Set by attachOwner. Read it with ownerOf(req). */
    owner?: OwnerIdentity | null;
  }
}

/** The owner attached to the request. Throws when attachOwner has not run or nobody is signed in. */
export function ownerOf(req: Pick<Request, "owner">): OwnerIdentity {
  const owner = req.owner;
  if (!owner) throw new Error("No owner on this request.");
  return owner;
}
