// Security headers on every answer the Worker gives. (Static files are covered by
// public/_headers, which the asset server reads.)
const HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  // Pages are never framed; the viewer opens as a full page.
  "x-frame-options": "DENY",
  // A share link's token is in its address: other sites only ever learn the origin.
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "permissions-policy": "camera=(), microphone=(), geolocation=(self)",
};

/** The same response with the security headers set (a header already present is kept). */
export function withSecurityHeaders(response: Response): Response {
  // 101 and opaque responses can't be rebuilt; none are sent today.
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(HEADERS)) if (!headers.has(name)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
