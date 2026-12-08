/// <reference types="vite/client" />

// The bindings and vars come from `wrangler types` (worker-configuration.d.ts). Secrets and
// local-only variables are typed here, optional until set.
declare namespace Cloudflare {
  interface Env {
    // Signs the app's requests to the flight converter and checks its claims
    // (src/server/signing.ts). Without it, conversions fail with a plain message.
    CONVERTER_KEY?: string;
    // Sign-in email (src/server/email.ts): EMAIL_PROVIDER, EMAIL_FROM and the EMAIL binding
    // are in wrangler.jsonc.
    // Secret, only for EMAIL_PROVIDER "resend".
    RESEND_API_KEY?: string;
    // Local development only (.dev.vars): see src/server/session.ts.
    DEV_SIGN_IN_EMAIL?: string;
  }
}
