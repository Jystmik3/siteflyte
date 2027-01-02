import { createFileRoute, useRouter } from "@tanstack/react-router";
import { LogOut, MailPlus, Trash2, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { HStack, VStack } from "@astryxdesign/core/Layout";
import { List, ListItem } from "@astryxdesign/core/List";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Switch } from "@astryxdesign/core/Switch";
import { Heading, Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { AppShell } from "@/client/components/AppShell";
import { PageHeader } from "@/client/components/PageHeader";
import { useConfirm } from "@/client/components/useConfirm";
import { REFRESH_NOW, sizeText } from "@/server/usage";
import {
  getAccounts,
  getUsage,
  inviteAccount,
  refreshUsageNow,
  removeAccount,
  resendInvite,
  setAccountEnabled,
  setAccountRole,
  signOutAccount,
} from "@/serverFunctions/accounts";

export const Route = createFileRoute("/accounts")({
  // Staff get `allowed: false` from the server and see a plain note.
  loader: () => getAccounts(),
  head: () => ({ meta: [{ title: "Accounts · SiteFlyte" }] }),
  component: AccountsPage,
});

type Loaded = Extract<Awaited<ReturnType<typeof getAccounts>>, { allowed: true }>;
type Account = Loaded["accounts"][number];

// One fixed zone (a per-copy setting later) so the server render and the browser agree.
const when = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", month: "short", day: "numeric" });

const EVENT_TEXT: Record<string, string> = {
  code_requested: "Asked for a sign-in code",
  code_failed: "Entered a wrong code",
  sign_in: "Signed in",
  recovery_sign_in: "Signed in with a recovery code",
  sign_out: "Signed out",
  sign_out_everywhere: "Signed out everywhere",
  invite_sent: "Invite sent",
  invite_accepted: "Invite accepted",
  level_changed: "Level changed",
  account_off: "Account switched off",
  account_on: "Account switched on",
  account_removed: "Account removed",
  email_failed: "Email could not be sent",
  email_limit: "Email not sent: hourly limit reached",
  owner_created: "Owner created by the account command",
  recovery_code_issued: "Recovery code issued by the account command",
  email_changed: "Email address changed by the account command",
  trial_waiting: "Free trial set: its 14 days start at the first sign-in",
  trial_started: "Free trial's 14 days started",
  trial_ended: "Free trial ended by the trial command",
  copy_paused: "Copy paused by the pause command",
  copy_resumed: "Copy turned back on by the pause command",
};

function statusText(a: Account): string {
  if (a.status === "off") return "Switched off";
  if (a.status === "invited") return `Invited, not signed in yet (invite ends ${day.format(a.inviteExpiresAt ?? 0)})`;
  if (a.status === "expired") return "Invite ran out";
  return a.lastSignInAt ? `Last signed in ${when.format(a.lastSignInAt)}` : "Active";
}

function AccountsPage() {
  const data = Route.useLoaderData();
  if (!data.allowed) {
    return (
      <AppShell>
        <PageHeader title="Accounts" description="Only an owner can see and change accounts." />
      </AppShell>
    );
  }
  return (
    <AppShell>
      <PageHeader
        title="Accounts"
        description="Who can sign in to this copy. Clients don't need an account: they use share links."
      />
      <People data={data} />
      <UsagePanel />
      <Log events={data.events} />
    </AppShell>
  );
}

function People({ data }: { data: Loaded }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"staff" | "owner">("staff");

  async function run(work: () => Promise<{ note?: string | null } | unknown>, done?: string) {
    setError(null);
    setNote(null);
    try {
      const result = (await work()) as { note?: string | null } | undefined;
      if (result?.note) setError(result.note);
      else if (done) setNote(done);
      await router.invalidate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  }

  return (
    <VStack gap={8}>
      {confirmDialog}
      {error && <Banner status="error" title={error} />}
      {note && <Banner status="success" title={note} />}

      <VStack gap={3}>
        <VStack gap={1}>
          <Heading level={2}>People</Heading>
          <Text type="supporting" color="secondary">
            An owner can do everything, including this page. Staff do all site work but can't change
            accounts. Switching an account off signs that person out at once.
          </Text>
        </VStack>
        <Card padding={1}>
          <List hasDividers density="spacious">
            {data.accounts.map((a) => {
              const me = a.id === data.me;
              return (
                <ListItem
                  key={a.id}
                  startContent={<Icon icon={UserRound} color={a.status === "off" ? "secondary" : "accent"} />}
                  label={
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <Text weight="medium" wordBreak="break-all">
                        {a.email}
                      </Text>
                      {a.name ? <Text color="secondary">{a.name}</Text> : null}
                      {me ? (
                        <Text type="supporting" color="secondary">
                          (you)
                        </Text>
                      ) : null}
                    </HStack>
                  }
                  description={statusText(a)}
                  endContent={
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <SegmentedControl
                        label={`Level for ${a.email}`}
                        size="sm"
                        value={a.role}
                        isDisabled={me}
                        onChange={(v) =>
                          void run(() => setAccountRole({ data: { id: a.id, role: v as "owner" | "staff" } }))
                        }
                      >
                        <SegmentedControlItem value="staff" label="Staff" />
                        <SegmentedControlItem value="owner" label="Owner" />
                      </SegmentedControl>
                      {a.status === "invited" || a.status === "expired" ? (
                        <IconButton
                          label={`Send the invite to ${a.email} again`}
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon={MailPlus} />}
                          clickAction={() =>
                            run(() => resendInvite({ data: { id: a.id } }), `Invite sent to ${a.email} again.`)
                          }
                        />
                      ) : (
                        <IconButton
                          label={`Sign ${a.email} out everywhere`}
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon={LogOut} />}
                          clickAction={() =>
                            run(
                              () => signOutAccount({ data: { id: a.id } }),
                              `${a.email} is signed out on every device.`,
                            )
                          }
                        />
                      )}
                      <Switch
                        label={a.status === "off" ? "Off" : "On"}
                        size="sm"
                        value={a.status !== "off"}
                        isDisabled={me}
                        changeAction={(on) => run(() => setAccountEnabled({ data: { id: a.id, enabled: on } }))}
                      />
                      <RemoveButton
                        email={a.email}
                        isDisabled={me}
                        confirm={() =>
                          ask({
                            title: `Remove ${a.email}?`,
                            description: "They will be signed out and can't sign in again.",
                            confirmLabel: "Remove",
                            destructive: true,
                          })
                        }
                        remove={() => run(() => removeAccount({ data: { id: a.id } }))}
                      />
                    </HStack>
                  }
                />
              );
            })}
          </List>
        </Card>
        <Card padding={4}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const result = await inviteAccount({ data: { email, name, role } });
                if (!result.note) {
                  setEmail("");
                  setName("");
                  setRole("staff");
                }
                return result;
              }, `Invite sent to ${email.trim()}. It works for 7 days.`);
            }}
          >
            <VStack gap={3}>
              <Heading level={3}>Add a person</Heading>
              <Text type="supporting" color="secondary">
                They get an email telling them to sign in here with that address. The invite works
                for 7 days.
              </Text>
              <Grid columns={{ minWidth: 200, max: 2 }} gap={3}>
                <TextInput
                  label="Email address"
                  type="email"
                  value={email}
                  isRequired
                  onChange={setEmail}
                />
                <TextInput label="Name" value={name} isOptional onChange={setName} />
              </Grid>
              <SegmentedControl label="Level" value={role} onChange={(v) => setRole(v as "staff" | "owner")}>
                <SegmentedControlItem value="staff" label="Staff" />
                <SegmentedControlItem value="owner" label="Owner" />
              </SegmentedControl>
              <HStack>
                <Button type="submit" variant="primary" label="Send invite" />
              </HStack>
            </VStack>
          </form>
        </Card>
      </VStack>
    </VStack>
  );
}

/** Asks first, then spins until the account is gone. Each row has its own, so two can run at once. */
function RemoveButton({
  email,
  isDisabled,
  confirm,
  remove,
}: {
  email: string;
  isDisabled: boolean;
  confirm: () => Promise<boolean>;
  remove: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!(await confirm())) return;
    setBusy(true);
    try {
      await remove();
    } finally {
      setBusy(false);
    }
  }
  return (
    <IconButton
      label={`Remove ${email}`}
      variant="ghost"
      size="sm"
      isDisabled={isDisabled}
      isLoading={busy}
      icon={<Icon icon={Trash2} />}
      // Not returned: the button would otherwise spin while the question is still open.
      clickAction={() => void go()}
    />
  );
}

type Usage = Awaited<ReturnType<typeof getUsage>>["sites"];

/** A database time (UTC, "2026-12-10 23:05:00") as the panel shows it, in Mountain Time. */
const countedText = (at: string | null) => (at ? when.format(new Date(`${at.replace(" ", "T")}Z`)) : "Not counted yet");

/** Storage and conversion time per site: the two things a copy pays Cloudflare for. */
function UsagePanel() {
  const [sites, setSites] = useState<Usage | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    getUsage()
      .then((r) => setSites(r.sites))
      .catch(() => setFailed(true));
  }, []);
  async function refresh() {
    setBusy(true);
    setNote(null);
    try {
      const r = await refreshUsageNow();
      setSites(r.sites);
      setNote(`Counted ${r.refreshed} ${r.refreshed === 1 ? "site" : "sites"} again.`);
    } catch {
      setNote("Couldn't count again. Try once more in a minute.");
    } finally {
      setBusy(false);
    }
  }
  const cell = { padding: "6px 10px", textAlign: "left" as const, verticalAlign: "top" as const };
  const num = { ...cell, textAlign: "right" as const, whiteSpace: "nowrap" as const };
  const total = (pick: (s: Usage[number]) => number) => (sites ?? []).reduce((sum, s) => sum + pick(s), 0);
  return (
    <VStack gap={3}>
      <VStack gap={1}>
        <Heading level={2}>Usage</Heading>
        <Text type="supporting" color="secondary">
          What each site stores, and how long its flights took to convert. Storage and converter
          time are what this copy costs to run; nothing here is billed to anyone. Storage is
          counted once a day, a few sites at a time, so each row says when its figure was counted
          (Mountain Time). Conversion minutes include attempts that failed or were retried.
        </Text>
      </VStack>
      {sites !== null && sites.length > 0 && (
        <HStack gap={3} vAlign="center" wrap="wrap">
          <Button label={busy ? "Counting…" : "Refresh now"} isDisabled={busy} clickAction={refresh} />
          <Text type="supporting" color="secondary">
            {note ?? `Counts the ${REFRESH_NOW.sites} sites with the oldest figures again.`}
          </Text>
        </HStack>
      )}
      <Card padding={2}>
        {failed ? (
          <Text color="secondary">Couldn't load usage. Reload the page to try again.</Text>
        ) : sites === null ? (
          <Text color="secondary">Loading…</Text>
        ) : sites.length === 0 ? (
          <Text color="secondary">No sites yet.</Text>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr>
                  <th scope="col" style={{ ...cell, fontWeight: 600 }}>Site</th>
                  <th scope="col" style={{ ...num, fontWeight: 600 }}>Stored</th>
                  <th scope="col" style={{ ...num, fontWeight: 600 }}>Files</th>
                  <th scope="col" style={{ ...num, fontWeight: 600 }}>Storage as of</th>
                  <th scope="col" style={{ ...num, fontWeight: 600 }}>Flights converted</th>
                  <th scope="col" style={{ ...num, fontWeight: 600 }}>Conversion minutes</th>
                </tr>
              </thead>
              <tbody>
                {sites.map((s) => (
                  <tr key={s.code} style={{ borderTop: "1px solid var(--color-border, rgba(128,128,128,.25))" }}>
                    <td style={{ ...cell, overflowWrap: "anywhere" }}>
                      {s.name} <Text type="supporting" color="secondary">{s.code}</Text>
                    </td>
                    <td style={num}>{s.bytes === null ? "" : sizeText(s.bytes)}</td>
                    <td style={num}>{s.files === null ? "" : s.files.toLocaleString("en-US")}</td>
                    <td style={num}>{countedText(s.countedAt)}</td>
                    <td style={num}>{s.flights}</td>
                    <td style={num}>{s.minutes.toFixed(0)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: "2px solid var(--color-border, rgba(128,128,128,.4))", fontWeight: 600 }}>
                  <td style={cell}>All sites</td>
                  <td style={num}>{sizeText(total((s) => s.bytes ?? 0))}</td>
                  <td style={num}>{total((s) => s.files ?? 0).toLocaleString("en-US")}</td>
                  <td style={num} />
                  <td style={num}>{total((s) => s.flights)}</td>
                  <td style={num}>{total((s) => s.minutes).toFixed(0)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </VStack>
  );
}

function Log({ events }: { events: Loaded["events"] }) {
  const cell = { padding: "6px 10px", textAlign: "left" as const, verticalAlign: "top" as const };
  return (
    <VStack gap={3}>
      <VStack gap={1}>
        <Heading level={2}>Sign-in log</Heading>
        <Text type="supporting" color="secondary">
          The newest 200 entries, kept for 180 days. Times are Mountain Time. "From" is a country
          and a shortened network address.
        </Text>
      </VStack>
      <Card padding={2}>
        {events.length === 0 ? (
          <Text color="secondary">Nothing yet.</Text>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr>
                  {["When", "What", "Account", "By", "From"].map((h) => (
                    <th key={h} scope="col" style={{ ...cell, fontWeight: 600 }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} style={{ borderTop: "1px solid var(--color-border, rgba(128,128,128,.25))" }}>
                    <td style={{ ...cell, whiteSpace: "nowrap" }}>{when.format(e.at)}</td>
                    <td style={cell}>{EVENT_TEXT[e.kind] ?? e.kind}</td>
                    <td style={{ ...cell, overflowWrap: "anywhere", minWidth: 150 }}>{e.email}</td>
                    <td style={{ ...cell, overflowWrap: "anywhere" }}>{e.actor}</td>
                    <td style={{ ...cell, whiteSpace: "nowrap" }}>{e.origin}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </VStack>
  );
}
