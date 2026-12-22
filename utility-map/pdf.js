// A small PDF writer for the site report: Letter pages, Helvetica text, lines, filled shapes and JPEG pictures.
// It has no dependencies. Coordinates are in points, measured from the top-left corner of the page.

// Advance widths of Helvetica and Helvetica-Bold for character codes 32 to 255 (WinAnsi), in 1/1000 of the font size.
const WIDTHS = {
  r: [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,
  667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,
  222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,556,556,556,222,556,333,1000,556,556,333,1000,667,333,1000,556,
  611,556,556,222,222,333,333,350,556,1000,333,1000,500,333,944,556,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,
  333,333,556,537,278,333,333,365,556,834,834,834,611,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,584,
  556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,584,556,556,556,556,556,
  556,556,556],
  b: [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,
  667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,
  278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,556,556,556,278,556,500,1000,556,556,333,1000,667,333,1000,556,
  611,556,556,278,278,500,500,350,556,1000,333,1000,556,333,944,556,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,
  333,333,611,556,278,333,333,365,556,834,834,834,611,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,584,
  556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,556,584,556,556,556,556,556,
  556,556,556],
};
// Characters outside Latin-1 that the report uses, mapped to their WinAnsi codes or to a plain stand-in.
const SPECIAL = { '\u2033': 0x22, '\u2032': 0x27, '\u2013': 0x96, '\u2014': 0x97, '\u2018': 0x91, '\u2019': 0x92, '\u201C': 0x93, '\u201D': 0x94,
  '\u2022': 0x95, '\u2026': 0x85, '\u2212': 0x2D, '\u2009': 0x20, '\u00A0': 0x20, '\u2192': 0x3E, '\u2265': 0x3E, '\u2264': 0x3C };

function codes(str) {
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c >= 32 && c < 127 || c >= 161 && c <= 255) out.push(c);
    else if (SPECIAL[ch] != null) out.push(SPECIAL[ch]);
    else if (c !== 10 && c !== 13) out.push(0x3F);
  }
  return out;
}
const num = v => String(Math.round(v * 100) / 100);
const rgb = hex => [1, 3, 5].map(i => num(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');

export function createPdf(info = {}) {
  const PW = 612, PH = 792, pages = [];
  let cur = null;
  const op = s => cur.ops.push(s);

  const api = {
    PW, PH,
    get pageCount() { return pages.length; },
    addPage() { cur = { ops: [], images: [] }; pages.push(cur); return api; },
    toPage(i) { cur = pages[i]; return api; },
    width(str, size, bold) {
      const w = WIDTHS[bold ? 'b' : 'r']; let t = 0;
      for (const c of codes(str)) t += w[c - 32] || 556;
      return t * size / 1000;
    },
    // break a string into lines no wider than maxW
    wrap(str, maxW, size, bold) {
      const lines = [];
      for (const para of String(str).split('\n')) {
        let line = '';
        for (const word of para.split(/\s+/).filter(Boolean)) {
          const trial = line ? line + ' ' + word : word;
          if (api.width(trial, size, bold) <= maxW || !line) line = trial; else { lines.push(line); line = word; }
          while (api.width(line, size, bold) > maxW && line.length > 1) {       // one word wider than the column
            let k = line.length - 1; while (k > 1 && api.width(line.slice(0, k), size, bold) > maxW) k--;
            lines.push(line.slice(0, k)); line = line.slice(k);
          }
        }
        lines.push(line);
      }
      return lines;
    },
    // y is the text baseline
    text(str, x, y, { size = 9, bold = false, color = '#000000', align = 'left' } = {}) {
      const cs = codes(str); if (!cs.length) return api;
      if (align !== 'left') { const w = api.width(str, size, bold); x -= align === 'right' ? w : w / 2; }
      op(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(color)} rg 1 0 0 1 ${num(x)} ${num(PH - y)} Tm <${cs.map(c => c.toString(16).padStart(2, '0')).join('')}> Tj ET`);
      return api;
    },
    line(x1, y1, x2, y2, { w = 0.5, color = '#000000', dash } = {}) {
      op(`q ${num(w)} w ${rgb(color)} RG ${dash ? `[${dash.map(num).join(' ')}] 0 d ` : ''}1 J ${num(x1)} ${num(PH - y1)} m ${num(x2)} ${num(PH - y2)} l S Q`);
      return api;
    },
    rect(x, y, w, h, { fill, stroke, lw = 0.5, r = 0 } = {}) {
      const Y = PH - y - h, k = 0.5523 * r;
      const path = r
        ? `${num(x + r)} ${num(Y)} m ${num(x + w - r)} ${num(Y)} l ${num(x + w - r + k)} ${num(Y)} ${num(x + w)} ${num(Y + r - k)} ${num(x + w)} ${num(Y + r)} c ` +
          `${num(x + w)} ${num(Y + h - r)} l ${num(x + w)} ${num(Y + h - r + k)} ${num(x + w - r + k)} ${num(Y + h)} ${num(x + w - r)} ${num(Y + h)} c ` +
          `${num(x + r)} ${num(Y + h)} l ${num(x + r - k)} ${num(Y + h)} ${num(x)} ${num(Y + h - r + k)} ${num(x)} ${num(Y + h - r)} c ` +
          `${num(x)} ${num(Y + r)} l ${num(x)} ${num(Y + r - k)} ${num(x + r - k)} ${num(Y)} ${num(x + r)} ${num(Y)} c h`
        : `${num(x)} ${num(Y)} ${num(w)} ${num(h)} re`;
      op(`q ${fill ? rgb(fill) + ' rg ' : ''}${stroke ? `${rgb(stroke)} RG ${num(lw)} w ` : ''}${path} ${fill && stroke ? 'B' : fill ? 'f' : 'S'} Q`);
      return api;
    },
    circle(x, y, r, { fill, stroke, lw = 0.5 } = {}) { return api.rect(x - r, y - r, 2 * r, 2 * r, { fill, stroke, lw, r }); },
    // a JPEG picture, given as bytes with its size in pixels
    image(bytes, pxW, pxH, x, y, w, h) {
      const name = 'Im' + (pages.reduce((t, p) => t + p.images.length, 0) + 1);
      cur.images.push({ name, bytes, pxW, pxH });
      op(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(PH - y - h)} cm /${name} Do Q`);
      return api;
    },
    build() {
      const enc = new TextEncoder(), chunks = [], offsets = [];
      let size = 0, objNo = 0;
      const put = data => { const b = typeof data === 'string' ? enc.encode(data) : data; chunks.push(b); size += b.length; };
      const obj = (id, body, stream) => {
        offsets[id] = size;
        put(`${id} 0 obj\n${body}\n`);
        if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
        put('endobj\n');
      };
      const hexStr = s => '<' + codes(s).map(c => c.toString(16).padStart(2, '0')).join('') + '>';
      put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
      // ids: 1 catalog, 2 page tree, 3 and 4 fonts, 5 document info, then for each page its object, its content and its pictures
      objNo = 5;
      const plan = pages.map(p => ({ page: ++objNo, content: ++objNo, images: p.images.map(() => ++objNo) }));
      obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
      obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${plan.map(p => p.page + ' 0 R').join(' ')}] >>`);
      obj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
      obj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
      obj(5, `<< /Title ${hexStr(info.title || 'Site report')} /Creator ${hexStr(info.creator || 'Houston utility map')} /Producer ${hexStr('Houston utility map')} >>`);
      pages.forEach((p, i) => {
        const ids = plan[i], xo = p.images.length ? ` /XObject << ${p.images.map((im, k) => `/${im.name} ${ids.images[k]} 0 R`).join(' ')} >>` : '';
        obj(ids.page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xo} >> /Contents ${ids.content} 0 R >>`);
        const body = enc.encode(p.ops.join('\n'));
        obj(ids.content, `<< /Length ${body.length} >>`, body);
        p.images.forEach((im, k) => obj(ids.images[k],
          `<< /Type /XObject /Subtype /Image /Width ${im.pxW} /Height ${im.pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>`, im.bytes));
      });
      const xref = size;
      put(`xref\n0 ${objNo + 1}\n0000000000 65535 f \n`);
      for (let id = 1; id <= objNo; id++) put(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
      put(`trailer\n<< /Size ${objNo + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
      const out = new Uint8Array(size); let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.length; }
      return out;
    },
  };
  return api;
}
