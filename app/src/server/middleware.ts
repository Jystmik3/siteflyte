import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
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
