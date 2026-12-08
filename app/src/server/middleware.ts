import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { isOwner } from "./access";
import { currentUser } from "./session";

/**
 * Puts the signed-in person on `context.user` for a server function; answers 401 when there
 * is none. Every server function that reads or changes data uses it.
 */
export const ensureUserMiddleware = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const user = await currentUser(getRequest(), env);
    if (!user) throw new Response("Sign in to continue.", { status: 401 });
    return next({ context: { user } });
  },
);

/** As above, for the owner only: account changes and the sign-in log. Staff get 403. */
export const ensureOwnerMiddleware = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const user = await currentUser(getRequest(), env);
    if (!user) throw new Response("Sign in to continue.", { status: 401 });
    if (!isOwner(user)) throw new Response("Only an owner can do that.", { status: 403 });
    return next({ context: { user } });
  },
);
