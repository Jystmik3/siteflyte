import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { HStack, VStack } from "@astryxdesign/core/Layout";
import { Heading, Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { SourceNote } from "@/client/components/AppShell";

// The only page a signed-out visitor can open. It talks to /auth/code and /auth/verify
// (src/server/authRoutes.ts) and loads no data of its own.
export const Route = createFileRoute("/sign-in")({
  head: () => ({ meta: [{ title: "Sign in · SiteFlyte" }] }),
  component: SignIn,
});

async function post(path: string, body: unknown): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return "Couldn't reach the server. Check your connection and try again.";
  }
  if (response.ok) return null;
  try {
    const data = (await response.json()) as { error?: unknown };
    if (typeof data.error === "string") return data.error;
  } catch {}
  return "That didn't work. Try again.";
}

/** Where to go after signing in: a path on this copy only. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get("next") ?? "";
  return /^\/(?![/\\])[A-Za-z0-9\-._~/?&=%$]*$/.test(next) && next.length <= 300 ? next : "/";
}

function SignIn() {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => {
    setSignedOut(new URLSearchParams(window.location.search).get("out") === "1");
  }, []);

  async function requestCode() {
    setBusy(true);
    setError(null);
    const problem = await post("/auth/code", { email });
    setBusy(false);
    if (problem) return setError(problem);
    setCode("");
    setSent(true);
    setStep("code");
  }

  async function verify() {
    setBusy(true);
    setError(null);
    const problem = await post("/auth/verify", { email, code });
    if (problem) {
      setBusy(false);
      return setError(problem);
    }
    // A full page load, so every page starts from the new session.
    window.location.assign(nextPath());
  }

  return (
    <main style={{ maxWidth: 420, margin: "12vh auto", padding: "0 20px" }}>
      <VStack gap={5}>
        <VStack gap={1}>
          <Text weight="semibold">SiteFlyte</Text>
          <Heading level={1}>Sign in</Heading>
        </VStack>
        {signedOut && !error && step === "email" && <Banner status="success" title="You're signed out." />}
        {error && <Banner status="error" title={error} />}
        <Card padding={5}>
          {step === "email" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void requestCode();
              }}
            >
              <VStack gap={4}>
                <Text color="secondary">
                  Enter your email address and we'll send you a 6-digit code. There is no password.
                </Text>
                <TextInput
                  label="Email address"
                  type="email"
                  autoComplete="email"
                  value={email}
                  isRequired
                  onChange={setEmail}
                />
                <HStack gap={2} wrap="wrap">
                  <Button type="submit" variant="primary" label="Email me a code" isLoading={busy} />
                  <Button
                    label="I already have a code"
                    variant="ghost"
                    isDisabled={!email.includes("@")}
                    clickAction={() => {
                      setError(null);
                      setSent(false);
                      setStep("code");
                    }}
                  />
                </HStack>
              </VStack>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void verify();
              }}
            >
              <VStack gap={4}>
                <Text color="secondary">
                  {sent
                    ? `If ${email} has an account here, a code is on its way. It works for 10 minutes, in this browser only. Check your spam folder if it doesn't arrive.`
                    : `Enter the code for ${email}: the 6-digit code you asked for in this browser, or the 12-digit one-time code from whoever runs this copy.`}
                </Text>
                <TextInput
                  label="Code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  isRequired
                  onChange={(v) => setCode(v.replace(/\D/g, "").slice(0, sent ? 6 : 12))}
                />
                <HStack gap={2} wrap="wrap">
                  <Button
                    type="submit"
                    variant="primary"
                    label="Sign in"
                    isLoading={busy}
                    isDisabled={code.length !== 6 && code.length !== 12}
                  />
                  <Button
                    label="Use a different email"
                    variant="ghost"
                    clickAction={() => {
                      setError(null);
                      setStep("email");
                    }}
                  />
                </HStack>
              </VStack>
            </form>
          )}
        </Card>
        <Text type="supporting" color="secondary">
          Accounts are for the owner and staff of this copy. If someone sent you a link to a site,
          open that link instead: it needs no sign-in.
        </Text>
        <SourceNote />
      </VStack>
    </main>
  );
}
