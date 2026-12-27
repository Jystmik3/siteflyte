// Markup report (WET-98): the site's markups as a PDF, one page each, with a picture of the map
// around it, its measurement and its description. The pictures come from main.js (it moves the map
// to each markup and copies what is drawn); this file only lays the pages out, so it runs in Node
// for the tests. jsPDF is passed in: the page loads it only when a report is asked for.

// jsPDF's built-in Helvetica covers Windows-1252 only. Anything else (emoji, other scripts) would
// print as garbage, so it becomes "?". The few the measurements use get plain stand-ins.
const CP1252_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
export function pdfSafe(s) {
  return String(s ?? '')
    .replace(/\u2212/g, '-')
    .replace(/\u0394/g, 'Delta ')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[^\n\x20-\x7e\xa0-\xff]/gu, (c) => (CP1252_EXTRA.includes(c) ? c : '?'));
}

/** The markups to report, by number, with only what the pages print. */
export function reportItems(features) {
  return features
    .filter((f) => f.get('n') && f.get('n') !== '…')
    .map((f) => ({
      feature: f,
      n: f.get('n'),
      name: f.get('name') || '',
      kind: f.get('kind') || 'Markup',
      label: String(f.get('label') ?? '').replace('Volume · ', ''),
      detail: f.get('detail') || '',
      description: f.get('description') || '',
      by: f.get('by') || '',
      createdAt: f.get('createdAt') || '',
      color: f.get('color') || '',
    }))
    .sort((a, b) => (Number(a.n) || 1e9) - (Number(b.n) || 1e9));
}

/** The largest size an image of w × h takes inside a box, keeping its shape. */
export function fitBox(w, h, boxW, boxH) {
  if (!(w > 0 && h > 0)) return { w: boxW, h: boxH };
  const k = Math.min(boxW / w, boxH / h);
  return { w: w * k, h: h * k };
}

/** "Report - Site name - 2026-12-26.pdf", with characters Windows refuses in file names removed. */
export function reportFileName(siteName, day) {
  const clean = String(siteName || 'Site').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return `Markup report - ${clean} - ${day}.pdf`;
}

// Letter, in points.
const W = 612, H = 792, M = 42, CW = W - 2 * M;
const INK = [20, 23, 28], GREY = [96, 102, 112], RULE = [210, 214, 220];

// Shortens one line to `maxW` points, ending in "…".
function ellipsize(doc, s, maxW) {
  if (doc.getTextWidth(s) <= maxW) return s;
  let t = s;
  while (t.length > 1 && doc.getTextWidth(`${t}…`) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

const hexRgb = (hex) => (/^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : [255, 204, 0]);

/**
 * Builds the report and returns the jsPDF document.
 * data: { siteName, flightText, madeText, overview?, items: [{ ...reportItems row, image? }] }
 * where an image is { dataUrl, width, height } (a JPEG).
 */
export function buildReport(JsPDF, data) {
  const doc = new JsPDF({ unit: 'pt', format: 'letter', compress: true });
  doc.setProperties({ title: pdfSafe(`Markup report: ${data.siteName}`), creator: 'SiteFlyte' });
  let y = M;

  // One line; `maxW` shortens it to fit.
  const text = (s, x, yy, { size = 10, bold = false, color = INK, align, maxW } = {}) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const t = pdfSafe(s).replace(/\n/g, ' ');
    doc.text(maxW ? ellipsize(doc, t, maxW) : t, x, yy, align ? { align } : undefined);
  };
  const widthOf = (s, size, bold) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    return doc.getTextWidth(pdfSafe(s));
  };
  // Wrapped lines from y down, starting a new page when they run out of room. Returns the new y.
  const para = (s, { size = 10, bold = false, color = INK, gap = 1.35 } = {}) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    const lines = doc.splitTextToSize(pdfSafe(s), CW);
    for (const line of lines) {
      if (y + size > H - M - 20) { doc.addPage(); y = M; }
      text(line, M, y + size, { size, bold, color });
      y += size * gap;
    }
    return y;
  };
  const image = (img, maxH) => {
    if (!img?.dataUrl) {
      doc.setDrawColor(...RULE);
      doc.rect(M, y, CW, 60);
      text('No picture: the map could not be copied here.', M + 10, y + 34, { size: 9, color: GREY });
      y += 72;
      return;
    }
    const { w, h } = fitBox(img.width, img.height, CW, maxH);
    const x = M + (CW - w) / 2;
    doc.addImage(img.dataUrl, 'JPEG', x, y, w, h, undefined, 'FAST');
    doc.setDrawColor(...RULE);
    doc.rect(x, y, w, h);
    y += h + 14;
  };
  const rule = () => { doc.setDrawColor(...RULE); doc.line(M, y, W - M, y); y += 12; };

  // --- Cover: site, flight, overview map and the list of markups.
  text('Markup report', M, y + 22, { size: 22, bold: true });
  y += 34;
  text(data.siteName, M, y + 14, { size: 14, bold: true, maxW: CW });
  y += 22;
  text(data.flightText, M, y + 10, { size: 10, color: GREY, maxW: CW });
  y += 15;
  text(`${data.items.length} markup${data.items.length === 1 ? '' : 's'} · Made ${data.madeText}`, M, y + 10, { size: 10, color: GREY });
  y += 24;
  if (data.overview) image(data.overview, 330);
  rule();
  for (const it of data.items) {
    const note = it.kind === 'Note';
    const title = `${it.n}.  ${it.name || it.kind}`;
    const right = note ? (it.name ? 'Note' : '') : `${it.kind}: ${it.label}`; // an unnamed note already reads "Note"
    if (y + 14 > H - M - 20) { doc.addPage(); y = M; }
    // The measurement keeps its room (up to half the line); the name takes the rest.
    const rightW = Math.min(widthOf(right, 10, false), CW / 2);
    text(title, M, y + 10, { size: 10, bold: true, maxW: CW - rightW - 12 });
    text(right, W - M, y + 10, { size: 10, color: GREY, align: 'right', maxW: CW / 2 });
    y += 16;
  }

  // --- One page per markup.
  for (const it of data.items) {
    doc.addPage();
    y = M;
    const [r, g, b] = hexRgb(it.color);
    doc.setFillColor(r, g, b);
    doc.circle(M + 11, y + 11, 11, 'F');
    const ink = 0.299 * r + 0.587 * g + 0.114 * b > 140 ? INK : [255, 255, 255];
    text(String(it.n), M + 11, y + 15, { size: 11, bold: true, color: ink, align: 'center' });
    text(it.name || it.kind, M + 30, y + 16, { size: 16, bold: true, maxW: CW - 30 });
    y += 34;
    image(it.image, 380);
    if (it.kind !== 'Note') { // a note has no measurement
      para(it.detail || `${it.kind}: ${it.label}`, { size: 10 });
      y += 8;
    }
    para('Description', { size: 11, bold: true });
    para(it.description || 'No description.', { size: 10, color: it.description ? INK : GREY });
    if (it.by || it.madeText) {
      y += 6;
      para([it.by && `Saved by ${it.by}`, it.madeText && `on ${it.madeText}`].filter(Boolean).join(' '), { size: 9, color: GREY });
    }
  }

  // --- Footer on every page.
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    text(`${data.siteName} · Markup report · SiteFlyte`, M, H - M + 14, { size: 8, color: GREY, maxW: CW - 80 });
    text(`Page ${p} of ${pages}`, W - M, H - M + 14, { size: 8, color: GREY, align: 'right' });
  }
  return doc;
}
