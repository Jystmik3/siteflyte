import { describe, expect, it } from "vitest";
import { codeMail, inviteMail, mailerFor, senderName } from "./email";

const mail = { to: "sam@example.com", subject: "S", text: "T", html: "<p>T</p>" };

describe("mailerFor", () => {
  it("uses Cloudflare Email Service by default", async () => {
    const calls: unknown[] = [];
    const EMAIL = { send: async (m: unknown) => void calls.push(m) };
    for (const EMAIL_PROVIDER of [undefined, "cloudflare", " Cloudflare "]) {
      await mailerFor({ EMAIL_PROVIDER, EMAIL_FROM: "signin@example.com", EMAIL, ORG_NAME: "Sky Co" }, { dev: false })(mail);
    }
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({ from: { name: "Sky Co", email: "signin@example.com" }, to: mail.to, subject: "S", text: "T", html: "<p>T</p>" });
  });

  it("uses Resend when chosen", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    await mailerFor({ EMAIL_PROVIDER: "resend", EMAIL_FROM: "signin@example.com", RESEND_API_KEY: "re_test" }, { dev: false, fetch })(mail);
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer re_test");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      from: "SiteFlyte <signin@example.com>",
      to: [mail.to],
      subject: "S",
      text: "T",
      html: "<p>T</p>",
    });
  });

  it("fails without leaking the key or the provider's reply when Resend refuses", async () => {
    const fetch = (async () => new Response("secret detail re_test", { status: 403 })) as unknown as typeof globalThis.fetch;
    const send = mailerFor({ EMAIL_PROVIDER: "resend", EMAIL_FROM: "signin@example.com", RESEND_API_KEY: "re_test" }, { dev: false, fetch });
    await expect(send(mail)).rejects.toThrow(/^Resend refused the message \(status 403\)\.$/);
  });

  it("fails when used if email is not set up", async () => {
    const cases = [
      {},
      { EMAIL_FROM: "signin@example.com" }, // no binding
      { EMAIL_PROVIDER: "resend", EMAIL_FROM: "signin@example.com" }, // no key
      { EMAIL_PROVIDER: "smtp", EMAIL_FROM: "signin@example.com" },
      { EMAIL_FROM: "Sky Co <signin@example.com>", EMAIL: { send: async () => {} } },
    ];
    for (const env of cases) await expect(mailerFor(env, { dev: false })(mail)).rejects.toThrow(/Email is not set up/);
  });

  it("prints instead of sending only on the dev server with no sender address set", async () => {
    // In dev with nothing to send from: resolves without any sender.
    await expect(mailerFor({}, { dev: true })(mail)).resolves.toBeUndefined();
    await expect(mailerFor({ EMAIL_PROVIDER: "cloudflare", EMAIL_FROM: " " }, { dev: true })(mail)).resolves.toBeUndefined();
    // A built copy, or a stray non-true value: no printing, it fails as "not set up".
    await expect(mailerFor({}, { dev: false })(mail)).rejects.toThrow();
    await expect(mailerFor({}, { dev: "true" as unknown as boolean })(mail)).rejects.toThrow();
    // In dev with a sender address set, the real sender is used.
    await expect(mailerFor({ EMAIL_PROVIDER: "resend", EMAIL_FROM: "a@example.com" }, { dev: true })(mail)).rejects.toThrow(/not set up/);
  });
});

describe("the messages", () => {
  it("the code email has the code, the copy's address and how long it lasts", () => {
    const m = codeMail("sam@example.com", "048213", "https://demo.example.com", "Sky Co");
    expect(m.subject).toBe("Your Sky Co sign-in code");
    expect(m.text).toContain("048213");
    expect(m.text).toContain("demo.example.com");
    expect(m.text).toContain("10 minutes");
    expect(m.text).toMatch(/didn't ask for this, ignore/);
    expect(m.html).toContain("048213");
    expect(m.html).not.toContain("<a ");
  });

  it("the invite email carries no code or secret, only the sign-in page", () => {
    const m = inviteMail("sam@example.com", "https://demo.example.com/accounts?x=1", "Sky Co", "owner@example.com");
    expect(m.text).toContain("https://demo.example.com/sign-in");
    expect(m.text).toContain("7 days");
    expect(m.text + m.html).not.toMatch(/\b\d{6}\b/);
    expect(m.html.match(/href="([^"]+)"/)![1]).toBe("https://demo.example.com/sign-in");
  });

  it("keeps an organization name from breaking the header or the page", () => {
    expect(senderName(`Evil" <x@y.com>\r\nBcc: z@z.com`)).toBe("Evil x@y.comBcc z@z.com".replace(/@/g, ""));
    expect(senderName("")).toBe("SiteFlyte");
    const m = codeMail("sam@example.com", "048213", "https://demo.example.com", "<script>alert(1)</script>");
    expect(m.html).not.toContain("<script>");
  });
});
