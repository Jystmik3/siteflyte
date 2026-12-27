import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { pdfSafe, reportItems, fitBox, reportFileName, buildReport } from './report.js';

const feat = (props) => ({ get: (k) => props[k] });

test('pdfSafe keeps Windows-1252 text, swaps the minus sign, drops the rest', () => {
  assert.equal(pdfSafe('Area: 1,234 ft²  · −2.5 ft'), 'Area: 1,234 ft²  · -2.5 ft');
  assert.equal(pdfSafe('“Pile” – north'), '“Pile” – north');
  assert.equal(pdfSafe('Crack 🚧 here'), 'Crack ? here');
  assert.equal(pdfSafe('a\r\nb'), 'a\nb');
  assert.equal(pdfSafe(null), '');
  assert.equal(pdfSafe('ΔZ +2.00 ft\tA → B'), 'Delta Z +2.00 ft  A -> B');
});

test('reportItems sorts by number and skips unsaved placeholders', () => {
  const items = reportItems([
    feat({ n: 3, kind: 'Area', label: '120 ft²' }),
    feat({ n: '…', kind: 'Distance', label: '1 ft' }),
    feat({ kind: 'Distance' }), // still being drawn
    feat({ n: 1, kind: 'Volume', label: 'Volume · 4.0 yd³ cut', name: 'Pile', description: 'Check' }),
  ]);
  assert.deepEqual(items.map((i) => i.n), [1, 3]);
  assert.equal(items[0].label, '4.0 yd³ cut');
  assert.equal(items[0].name, 'Pile');
  assert.equal(items[1].name, '');
});

test('fitBox keeps the shape inside the box', () => {
  assert.deepEqual(fitBox(200, 100, 100, 100), { w: 100, h: 50 });
  assert.deepEqual(fitBox(100, 200, 100, 100), { w: 50, h: 100 });
  assert.deepEqual(fitBox(0, 0, 10, 20), { w: 10, h: 20 });
});

test('reportFileName drops characters Windows refuses', () => {
  assert.equal(reportFileName('Lot 7: "North"/East', '2026-12-26'), 'Markup report - Lot 7 North East - 2026-12-26.pdf');
  assert.equal(reportFileName('', '2026-12-26'), 'Markup report - Site - 2026-12-26.pdf');
});

// Uncompressed, so the test can find the words in the file.
class PlainPDF extends jsPDF { constructor(o) { super({ ...o, compress: false }); } }

// A 1×1 white JPEG, enough for jsPDF to place.
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

test('buildReport: a cover page, then one page per markup, numbered', () => {
  const items = reportItems([
    feat({ n: 1, kind: 'Area', label: '120 ft²', detail: 'Area: 120 ft²  (0.003 ac)\nPerimeter: 44.00 ft', name: 'Pothole', description: 'Patch before paving.', by: 'Pat', color: '#ff0000' }),
    feat({ n: 2, kind: 'Distance', label: '30.94 ft', detail: 'Distance: 30.94 ft' }),
  ]).map((it, i) => ({ ...it, image: i === 0 ? { dataUrl: JPEG, width: 4, height: 3 } : null }));
  const doc = buildReport(PlainPDF, {
    siteName: 'Main St', flightText: 'Flight: 2026-12-23', madeText: '2026-12-26 9:00 AM',
    overview: { dataUrl: JPEG, width: 16, height: 9 }, items,
  });
  assert.equal(doc.getNumberOfPages(), 3);
  const pdf = doc.output();
  assert.ok(pdf.startsWith('%PDF-'));
  for (const s of ['Markup report', 'Pothole', 'Patch before paving.', 'No description.', 'Page 3 of 3', 'Saved by Pat']) {
    assert.ok(pdf.includes(s), `missing "${s}"`);
  }
});

test('buildReport: a long list of markups runs onto more cover pages', () => {
  const items = reportItems(Array.from({ length: 60 }, (_, i) => feat({ n: i + 1, kind: 'Distance', label: `${i} ft` })));
  const doc = buildReport(jsPDF, { siteName: 'S', flightText: 'F', madeText: 'M', items });
  assert.ok(doc.getNumberOfPages() >= 62);
});

test('buildReport: long names are shortened to fit, long words wrap inside the page', () => {
  const long = 'North parking lot stockpile beside the east fence line near the loading dock and the gate';
  const url = `https://example.com/${'x'.repeat(300)}`;
  const items = reportItems([feat({ n: 1, kind: 'Area', label: '1,234,567 ft²', name: long, description: url })]);
  const doc = buildReport(PlainPDF, { siteName: 'S', flightText: 'F', madeText: 'M', items });
  const pdf = doc.output();
  // It fits the cover list at 10 pt, but the 16 pt page title is shortened.
  assert.equal(pdf.split(long).length - 1, 1);
  assert.ok(pdf.split('North parking lot').length - 1 >= 2);
  // Every text line starts inside the left margin and fits the page width.
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  for (const line of doc.splitTextToSize(url, 528)) assert.ok(doc.getTextWidth(line) <= 528.5);
});

test('buildReport: a note has no measurement line', () => {
  const items = reportItems([feat({ n: 1, kind: 'Note', label: 'Note', detail: '', name: 'Crack', description: 'North edge.' })]);
  const pdf = buildReport(PlainPDF, { siteName: 'S', flightText: 'F', madeText: 'M', items }).output();
  assert.ok(pdf.includes('Crack') && pdf.includes('North edge.'));
  assert.ok(!pdf.includes('Note: Note'));
});
