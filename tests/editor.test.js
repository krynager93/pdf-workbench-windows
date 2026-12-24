// Tests of the editor in a real browser: open a PDF, edit it, save it and look inside the saved file.
// Run with:  node --test     Needs Node 20 or newer and Playwright, once:
//   npm install -g playwright && npx playwright install chromium
// Node doesn't look in the global folder by itself, so point it there: set NODE_PATH to what `npm root -g` prints.
// The test PDFs are made here with the bundled pdf-lib, so there are no fixture files.
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..');
const { PDFDocument, PDFName, PDFString, PDFHexString, PDFRawStream, PDFDict, decodePDFRawStream, StandardFonts } = require('../lib/pdf-lib.min.js');
const N = PDFName.of;

let browser, server, url;
before(async () => {
  server = http.createServer((req, res) => {
    const f = path.join(root, req.url === '/' ? 'pdf-workbench.html' : path.normalize(req.url.split('?')[0]));
    if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', f.endsWith('.js') ? 'text/javascript' : 'text/html'); res.end(fs.readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

/* ---------- the editor ---------- */
async function editor(t, init) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1300, height: 900 } });
  t.after(() => context.close());
  const p = await context.newPage();
  p.setDefaultTimeout(15000);
  await p.addInitScript(() => { delete window.showSaveFilePicker; });
  if (init) await p.addInitScript(init);
  await p.goto(url);
  const file = ([name, bytes]) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  const ed = {
    p,
    async open(...files) {   // [name, bytes], ...
      await p.setInputFiles('#fileOpen', files.map(file));
      await p.waitForFunction(name => baseName + '.pdf' === name && pages.length && document.querySelector('.page canvas').width, files.at(-1)[0]);
    },
    merge: (...files) => p.setInputFiles('#fileAdd', files.map(file)),
    annotate: (a, i = 0) => p.evaluate(([a, i]) => { const s = snap(); pages[i].annots.push({ id: nid('a'), rot: 0, ...a }); pushUndo(s); redrawAll(); }, [a, i]),
    async save(start = () => p.keyboard.press('Control+s')) {
      const [d] = await Promise.all([p.waitForEvent('download'), start()]);
      return new Uint8Array(fs.readFileSync(await d.path()));
    },
    tabs: () => p.evaluate(() => { stashTab(); return tabs.map(t => ({ name: t.baseName, pages: t.pages.length, dirty: t.dirty })); }),
    toast: () => p.textContent('#toast'),
    // Text of each page of a PDF, as pdf.js reads it
    text: bytes => p.evaluate(async data => {
      const doc = await pdfjsLib.getDocument({ data: new Uint8Array(data) }).promise, out = [];
      for (let i = 1; i <= doc.numPages; i++) out.push((await (await doc.getPage(i)).getTextContent()).items.map(it => it.str + (it.hasEOL ? '\n' : ' ')).join(''));
      return out;
    }, [...bytes]),
    // [x1, y1, x2, y2] of the pixels on page 1 that match, in PDF units, or null
    bounds: (bytes, colour) => p.evaluate(async ([data, colour]) => {
      const pg = await (await pdfjsLib.getDocument({ data: new Uint8Array(data) }).promise).getPage(1), vp = pg.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      const ctx = c.getContext('2d'); await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      const px = ctx.getImageData(0, 0, c.width, c.height).data, near = i => colour.every((v, k) => Math.abs(px[i + k] - v) < 40);
      let b = null;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (near((y * c.width + x) * 4))
        b = b ? [Math.min(b[0], x), Math.min(b[1], c.height - y), Math.max(b[2], x), Math.max(b[3], c.height - y)] : [x, c.height - y, x, c.height - y];
      return b;
    }, [[...bytes], colour]),
  };
  return ed;
}
const near = (got, want, by = 3) => assert.ok(got && got.every((v, i) => Math.abs(v - want[i]) <= by), `expected about ${want}, got ${got}`);

/* ---------- test PDFs ---------- */
// One entry per page: its raw content, e.g. '(Hello) Tj' (see `line`). `more` can change the document before it's saved.
const line = (s, y = 700, font = 'F1') => `BT /${font} 12 Tf 72 ${y} Td (${s}) Tj ET\n`;
async function makePdf(contents, more) {
  const doc = await PDFDocument.create(), fonts = { F1: await doc.embedFont(StandardFonts.Helvetica), F2: await doc.embedFont(StandardFonts.Courier) };
  for (const c of contents) {
    const pg = doc.addPage([612, 792]);
    pg.node.set(N('Resources'), doc.context.obj({ Font: { F1: fonts.F1.ref, F2: fonts.F2.ref } }));
    pg.node.set(N('Contents'), doc.context.register(doc.context.stream(c)));
  }
  await more?.(doc, doc.getPages(), doc.context);
  return doc.save({ useObjectStreams: false });
}
const link = (ctx, dest) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 600, 200, 620], ...dest }));
// Everything in a file, with its streams unpacked, to search for things that shouldn't be there
async function contents(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.context.enumerateIndirectObjects().map(([ref, o]) => {
    let s = `${ref} ${o instanceof PDFRawStream ? o.dict : o}`;
    if (o instanceof PDFRawStream && o.dict.get(N('Subtype')) !== N('Image')) try { s += Buffer.from(decodePDFRawStream(o).decode()).toString('latin1'); } catch { }
    return s;
  }).join('\n');
}
// The size of each picture in a file (grey ones are only the transparency of another)
const imagesIn = async bytes => (await PDFDocument.load(bytes)).context.enumerateIndirectObjects().map(([, o]) => o.dict).filter(d => d?.get(N('Subtype')) === N('Image') && d.get(N('ColorSpace')) !== N('DeviceGray'))
  .map(d => [d.get(N('Width')).asNumber(), d.get(N('Height')).asNumber()]);
const hex = s => PDFHexString.fromText(s).toString().slice(1, -1);

/* ---------- deleted pages ---------- */
// Page 2 is deleted. Page 1 links to it in every way a PDF can, and to page 3, which stays.
const linkedPdf = () => makePdf([line('Page one'), line('SECRETPAGE'), line('Page three')], (doc, pgs, ctx) => {
  const [one, two, three] = pgs.map(p => p.ref), dest = p => [p, 'Fit'];
  pgs[0].node.set(N('Annots'), ctx.obj([
    link(ctx, { Dest: dest(two) }), link(ctx, { A: { S: 'GoTo', D: dest(two) } }), link(ctx, { A: { S: 'GoTo', D: PDFString.of('second') } }),
    link(ctx, { Dest: dest(three) })]));
  const item = ctx.nextRef(), outline = ctx.register(ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  ctx.assign(item, ctx.obj({ Title: PDFString.of('Second'), Parent: outline, Dest: dest(two) }));
  doc.catalog.set(N('Outlines'), outline);
  doc.catalog.set(N('OpenAction'), ctx.obj(dest(two)));
  doc.catalog.set(N('Names'), ctx.obj({ Dests: { Names: [PDFString.of('second'), { D: dest(two) }] } }));
  // Accessibility tags: page 2's repeat its text
  const tags = ctx.nextRef(), tag = (pg, text) => ctx.register(ctx.obj({ Type: 'StructElem', S: 'P', P: tags, Pg: pg, K: 0, ActualText: PDFString.of(text) }));
  const a = tag(one, 'KEPTTAG'), b = tag(two, 'SECRETTAG');
  ctx.assign(tags, ctx.obj({ Type: 'StructTreeRoot', K: [a, b], ParentTree: { Nums: [0, [a], 1, [b]] } }));
  doc.catalog.set(N('StructTreeRoot'), tags);
  const form = doc.getForm(), pub = form.createTextField('public'), priv = form.createTextField('private');
  pub.setText('PUBLICVALUE'); pub.addToPage(pgs[0], { x: 72, y: 300, width: 200, height: 20 });
  priv.setText('SECRETVALUE'); priv.addToPage(pgs[1], { x: 72, y: 300, width: 200, height: 20 });
  form.acroForm.dict.set(N('CO'), ctx.obj([priv.ref, pub.ref]));
});
function noSecrets(all) {
  for (const s of ['SECRETPAGE', 'SECRETTAG', 'SECRETVALUE', hex('SECRETVALUE')]) assert.ok(!all.includes(s), s + ' is still in the file');
}
test('a deleted page is gone from the saved file, whatever pointed to it', async t => {
  const ed = await editor(t); await ed.open(['a.pdf', await linkedPdf()]);
  await ed.p.evaluate(() => deletePage(pages[1].id));
  const out = await ed.save(), all = await contents(out);
  noSecrets(all);
  assert.ok(all.includes('KEPTTAG'), 'the tags of the other pages stay');
  const doc = await PDFDocument.load(out);
  assert.deepEqual(doc.getForm().getFields().map(f => f.getName()), ['public']);
  assert.equal(doc.getForm().getTextField('public').getText(), 'PUBLICVALUE');
  const links = doc.getPage(0).node.Annots(), targets = [];
  for (let i = 0; i < links.size(); i++) { const d = links.lookup(i, PDFDict).lookup(N('Dest')); if (d) targets.push(String(d.get(0))); }
  assert.deepEqual(targets, [String(doc.getPage(1).ref)], 'the link to a page that stays still works');
});
test('a deleted page is gone from a merged file too', async t => {
  const ed = await editor(t); await ed.open(['a.pdf', await linkedPdf()]);
  await ed.merge(['b.pdf', await makePdf([line('Other file')])]);
  await ed.p.waitForFunction(() => pages.length === 4);
  await ed.p.evaluate(() => { const id = pages[0].id; deletePage(pages[1].id); movePage(pages.at(-1).id, id, false); });
  const out = await ed.save();
  noSecrets(await contents(out));
  assert.deepEqual((await ed.text(out)).map(s => s.trim().split('\n')[0].trim()), ['Other file', 'Page one', 'Page three']);
});

/* ---------- tabs ---------- */
const many = n => makePdf(Array.from({ length: n }, (_, i) => line('Page ' + (i + 1))));
const slowOpen = () => {   // loading waits until the test calls release()
  window.gate = new Promise(r => window.release = r);
  const read = File.prototype.arrayBuffer;
  File.prototype.arrayBuffer = async function () { if (this.name.startsWith('slow')) await gate; return read.call(this); };
};
test('switching tabs while a file opens leaves the other tab alone', async t => {
  const ed = await editor(t, slowOpen); await ed.open(['one.pdf', await many(1)]); await ed.open(['two.pdf', await many(2)]);
  await ed.annotate({ type: 'rect', x1: 100, y1: 100, x2: 200, y2: 200, color: '#ff0000', width: 2 });
  await ed.p.setInputFiles('#fileOpen', { name: 'slow.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await many(5)) });
  await ed.p.waitForSelector('#busy:not(.hidden)');
  await ed.p.evaluate(() => { switchTab(tabs[0].id); release(); });
  await ed.p.waitForFunction(() => pages.length === 5);
  assert.deepEqual(await ed.tabs(), [{ name: 'one', pages: 1, dirty: false }, { name: 'two', pages: 2, dirty: true }, { name: 'slow', pages: 5, dirty: false }]);
});
test('merged pages go to the tab the merge was started in', async t => {
  const ed = await editor(t, slowOpen); await ed.open(['one.pdf', await many(1)]); await ed.open(['two.pdf', await many(2)]);
  await ed.merge(['slow.pdf', await many(3)]);
  await ed.p.waitForSelector('#busy:not(.hidden)');
  await ed.p.evaluate(() => { switchTab(tabs[0].id); release(); });
  await ed.p.waitForSelector('#busy.hidden', { state: 'attached' });
  assert.deepEqual(await ed.tabs(), [{ name: 'one', pages: 1, dirty: false }, { name: 'two', pages: 5, dirty: true }]);
  await ed.p.evaluate(() => { switchTab(tabs[1].id); undo(); });
  assert.equal(await ed.p.evaluate(() => pages.length), 2, 'one undo takes the merge back');
});

/* ---------- what was typed or drawn looks the same in the saved file ---------- */
test('text in any language is saved as it looks on screen', async t => {
  const ed = await editor(t); await ed.open(['a.pdf', await makePdf([line('Page')])]);
  await ed.annotate({ type: 'text', x: 100, y: 500, size: 20, color: '#ff0000', text: 'plain é\nŁódź Жук 你好' });
  const out = await ed.save();
  const text = (await ed.text(out))[0];
  assert.match(text, /plain é/); assert.ok(!text.includes('?'), 'no letters were replaced');
  assert.equal((await imagesIn(out)).length, 1, 'only the line Helvetica cannot write is a picture');
  const [x1, y1, , y2] = await ed.bounds(out, [255, 0, 0]);
  near([x1, y1, y2], [101, 471, 516], 5);   // two lines, the second 24 below the first
});
test('a phone photo is saved the way up it was shown', async t => {
  const ed = await editor(t); await ed.open(['a.pdf', await makePdf([line('Page')])]);
  const upright = await ed.p.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 80; c.height = 40;   // stored lying on its side, red on the left
    const x = c.getContext('2d'); x.fillStyle = '#00f'; x.fillRect(0, 0, 80, 40); x.fillStyle = '#f00'; x.fillRect(0, 0, 40, 40);
    const b = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 1))).arrayBuffer());
    const exif = [0xFF, 0xE1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];   // orientation 6
    const load = async parts => { const r = await loadImage(new File(parts, 'a.jpg', { type: 'image/jpeg' })); if (typeof r === 'string') return r; const id = nid('i'); images[id] = r; return id; };
    const plain = await load([b]), id = await load([b.slice(0, 2), new Uint8Array(exif), b.slice(2)]);
    pages[0].annots.push({ id: nid('a'), type: 'image', img: id, x1: 100, y1: 300, x2: 200, y2: 500, rot: 0 });
    return images[plain].bytes.length === b.length;   // an upright photo isn't compressed again
  });
  assert.ok(upright);
  const out = await ed.save();
  assert.deepEqual(await imagesIn(out), [[40, 80]]);
  near(await ed.bounds(out, [255, 0, 0]), [100, 400, 200, 500]);
  near(await ed.bounds(out, [0, 0, 255]), [100, 300, 200, 400]);
});
const blue = '0 0 1 rg 200 200 100 100 re f\n';   // drawn at half size, so at 100-150
for (const [what, content] of [['leaves its scale in force', '.5 0 0 .5 0 0 cm q q\n' + line('Q \\) (Q)') + blue],
  ['has an extra Q and an inline picture', '.5 0 0 .5 0 0 cm Q\nq BI /W 1 /H 1 /BPC 8 /CS /G ID q EI Q q\n' + blue]])
  test('edits land in the right place on a page that ' + what, async t => {
    const ed = await editor(t); await ed.open(['a.pdf', await makePdf([content])]);
    await ed.annotate({ type: 'rect', x1: 200, y1: 300, x2: 300, y2: 350, color: '#ff0000', width: 2 });
    const out = await ed.save();
    near(await ed.bounds(out, [255, 0, 0]), [199, 299, 301, 351]);
    near(await ed.bounds(out, [0, 0, 255]), [100, 100, 150, 150]);
  });

/* ---------- long documents ---------- */
test('only pages near the screen take memory for their edits', async t => {
  const ed = await editor(t); await ed.open(['a.pdf', await many(120)]);
  await ed.annotate({ type: 'rect', x1: 100, y1: 700, x2: 300, y2: 760, color: '#ff0000', width: 2 }, 119);
  const megabytes = () => ed.p.evaluate(() => [...pageViews.values()].reduce((n, v) => n + v.ov.width * v.ov.height * 4 / 1048576, 0));
  assert.ok(await megabytes() < 60);
  await ed.p.evaluate(() => scrollToPage(pages.at(-1).id));
  await ed.p.waitForFunction(() => { const v = pageViews.get(pages.at(-1).id); return v.rendered && v.bboxes.size === 1; });
  await ed.p.waitForFunction(() => !pageViews.get(pages[0].id).ov.width);
  assert.ok(await megabytes() < 60);
});

/* ---------- search ---------- */
test('search finds text that the PDF stores in pieces', async t => {
  const pieces = 'BT /F1 12 Tf 72 700 Td (Total ) Tj /F2 12 Tf (Amount) Tj /F1 12 Tf ( due today) Tj 0 -20 Td (Inv) Tj /F2 12 Tf (oice) Tj /F1 12 Tf 0 -20 Td (left) Tj 200 0 Td (right) Tj ET';
  const ed = await editor(t); await ed.open(['a.pdf', await makePdf([pieces])]);
  const find = q => ed.p.evaluate(async q => { $('#searchInput').value = q; await runSearch(); return [$('#searchInfo').textContent, [...searchHits.values()].flat().map(r => Math.round(r.y1 / 20))]; }, q);
  assert.equal((await find('total  amount DUE'))[0], '1 match on 1 page');
  const [info, rows] = await find('invoice');
  assert.equal(info, '1 match on 1 page'); assert.deepEqual(rows, [34, 34], 'both pieces are highlighted');
  assert.equal((await find('today invoice'))[0], '1 match on 1 page');
  assert.equal((await find('left right'))[0], '1 match on 1 page');
  assert.equal((await find('leftright'))[0], 'No matches');
  for (const word of ['İstanbul Ł', 'I\u0307stanbul Ł']) for (const q of ['İSTANBUL ł', 'i\u0307stanbul ł', 'istanbul ł'])
    assert.deepEqual(await ed.p.evaluate(([word, q]) => { const { low, shown, at } = searchText([{ str: word }]); return [low.indexOf(lowerCase(q)), low.length, shown.length, at.length]; }, [word, q]), [0, 10, 10, 10], q);
});

/* ---------- saving keeps the document ---------- */
const formPdf = () => makePdf([line('Page one'), line('Page two')], (doc, pgs, ctx) => {
  doc.setTitle('My title');
  const item = ctx.nextRef(), outline = ctx.register(ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  ctx.assign(item, ctx.obj({ Title: PDFString.of('Chapter 2'), Parent: outline, Dest: [pgs[1].ref, 'Fit'] }));
  doc.catalog.set(N('Outlines'), outline);
  const form = doc.getForm();
  ['name', 'city'].forEach((n, i) => { const f = form.createTextField(n); f.setText('old ' + n); f.addToPage(pgs[0], { x: 72, y: 600 - i * 40, width: 200, height: 24 }); });
});
test('a saved PDF keeps its fillable form, bookmarks and title', async t => {
  const ed = await editor(t); await ed.open(['form.pdf', await formPdf()]);
  await ed.annotate({ type: 'rect', x1: 100, y1: 100, x2: 200, y2: 200, color: '#ff0000', width: 2 });
  await ed.p.locator('.pdf-field').first().fill('Femi'); await ed.p.locator('.pdf-field').first().blur();
  const out = await ed.save(), doc = await PDFDocument.load(out);
  assert.equal(doc.getTitle(), 'My title');
  assert.ok((await contents(out)).includes('Chapter 2'));
  assert.equal(doc.getForm().getTextField('name').getText(), 'Femi');
  assert.equal(doc.getForm().getTextField('city').getText(), 'old city');
  const again = await editor(t); await again.open(['saved.pdf', out]);
  assert.equal(await again.p.locator('.pdf-field').first().inputValue(), 'Femi', 'the field can still be filled in');
});
test('form values in any language can be saved', async t => {
  for (const merged of [false, true]) {
    const ed = await editor(t); await ed.open(['form.pdf', await formPdf()]);
    if (merged) { await ed.merge(['b.pdf', await makePdf([line('Other')])]); await ed.p.waitForFunction(() => pages.length === 3 && document.querySelector('.pdf-field')); }
    await ed.p.locator('.pdf-field').first().fill('Łódź'); await ed.p.locator('.pdf-field').first().blur();
    const out = await ed.save();
    if (!merged) assert.equal((await PDFDocument.load(out)).getForm().getTextField('name').getText(), 'Łódź');
    assert.equal((await imagesIn(out)).length, 1, 'the value is drawn in the field');
    assert.ok(!(await ed.text(out))[0].includes('old name'));
  }
});
