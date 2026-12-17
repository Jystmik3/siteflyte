import { ImageUp, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Layout";
import { Heading, Text } from "@astryxdesign/core/Text";
import { useConfirm } from "@/client/components/useConfirm";

const MAX_BYTES = 512 * 1024;
const ACCEPT = "image/svg+xml,.svg,image/png,image/jpeg,image/webp";

/**
 * The site's client logo (for example the GC's), shown in the map's header beside SiteFlyte.
 * The preview sits on the viewer's header color, so a logo made for light backgrounds shows
 * here as it will there.
 */
/** closed: the site is closed, so the logo is shown but can't be uploaded, replaced or removed. */
export function ClientLogoSection({ code, closed = false }: { code: string; closed?: boolean }) {
  const url = `/data/${code.toLowerCase()}/logo`;
  // undefined: still checking; null: none; string: cache-busting key for the preview.
  const [logo, setLogo] = useState<string | null | undefined>(undefined);
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // Whether the site has a logo. A failed check shows as an error, not as "no logo".
  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok || res.status === 404) setLogo(res.ok ? String(Date.now()) : null);
      else throw new Error(`Couldn't check the logo (${res.status}).`);
    } catch (e) {
      setLogo(null);
      setError(e instanceof Error ? e.message : "Couldn't check the logo.");
    }
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);

  async function upload(file: File) {
    setError(null);
    if (input.current) input.current.value = "";
    const type = file.type || (/\.svg$/i.test(file.name) ? "image/svg+xml" : "");
    if (!/^image\/(svg\+xml|png|jpeg|webp)$/.test(type))
      return setError(`${file.name} isn't an SVG, PNG, JPG or WebP image.`);
    if (file.size > MAX_BYTES) return setError(`${file.name} is over 512 KB.`);
    setBusy(true);
    try {
      const res = await fetch(url, { method: "PUT", headers: { "content-type": type }, body: file });
      if (!res.ok) throw new Error(await res.text());
    } catch (e) {
      setError(e instanceof Error ? e.message : "That upload didn't work.");
    } finally {
      await load();
      setBusy(false);
    }
  }

  async function remove() {
    const yes = await ask({
      title: "Remove the client logo?",
      description: "The map goes back to SiteFlyte only.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!yes) return;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(url, { method: "DELETE" });
      if (!res.ok) throw new Error(await res.text());
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      await load();
      setBusy(false);
    }
  }

  return (
    <VStack gap={3}>
      {confirmDialog}
      <VStack gap={1}>
        <Heading level={2}>Client logo</Heading>
        <Text type="supporting" color="secondary">
          Shown at the top of the map and 3D view, for everyone who opens this site, share links
          included. SVG, PNG, JPG or WebP, up to 512 KB. The header is dark, so use a version
          made for dark backgrounds (white or light lettering). Ask the client before using their
          logo.
          {closed && " This site is closed, so the logo can't be changed until an owner reopens it."}
        </Text>
      </VStack>
      {error && <Banner status="error" title={error} />}
      <div className="client-logo-preview" aria-live="polite">
        {logo === undefined ? (
          <Text color="secondary">Checking…</Text>
        ) : logo === null ? (
          <Text color="secondary">No logo yet</Text>
        ) : (
          <img src={`${url}?v=${logo}`} alt="Client logo" />
        )}
      </div>
      {!closed && (
      <>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
      />
      <HStack gap={2}>
        <Button
          size="sm"
          label={logo ? "Replace logo" : "Upload logo"}
          icon={<Icon icon={ImageUp} />}
          isLoading={busy}
          clickAction={() => input.current?.click()}
        />
        {logo && (
          <Button
            size="sm"
            variant="ghost"
            label="Remove"
            icon={<Icon icon={Trash2} />}
            isDisabled={busy}
            clickAction={() => void remove()}
          />
        )}
      </HStack>
      </>
      )}
    </VStack>
  );
}
