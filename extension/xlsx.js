// 엑셀 파일(.xlsx)의 첫 시트를 2차원 배열로 읽는다. xlsx는 XML을 담은 zip이다.
const el = (node, name) => [...node.getElementsByTagNameNS('*', name)];

async function unzip(buffer) {
  const v = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('엑셀(.xlsx) 파일이 아니거나 암호가 걸려 있습니다.');
  const files = new Map();
  let at = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    const nameLen = v.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLen));
    files.set(name, { method: v.getUint16(at + 10, true), size: v.getUint32(at + 20, true), offset: v.getUint32(at + 42, true) });
    at += 46 + nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.offset + 30 + v.getUint16(f.offset + 26, true) + v.getUint16(f.offset + 28, true);
    let stream = new Blob([new Uint8Array(buffer, start, f.size)]).stream();
    if (f.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    return new DOMParser().parseFromString(await new Response(stream).text(), 'application/xml');
  };
}

// 한자 병기 등 발음 정보(rPh)는 본문이 아니므로 뺀다.
const textIn = (node) => el(node, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join('');
const column = (ref) => [...ref.match(/^[A-Z]+/)[0]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export async function readXlsx(buffer) {
  const read = await unzip(buffer);
  const book = await read('xl/workbook.xml');
  const rels = await read('xl/_rels/workbook.xml.rels');
  if (!book || !rels) throw new Error('엑셀(.xlsx) 형식을 읽지 못했습니다.');
  const id = [...el(book, 'sheet')[0].attributes].find((a) => a.localName === 'id').value;
  const target = el(rels, 'Relationship').find((r) => r.getAttribute('Id') === id).getAttribute('Target');
  const sheet = await read(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  const strings = await read('xl/sharedStrings.xml');
  const shared = strings ? el(strings, 'si').map(textIn) : [];
  return el(sheet, 'row').map((row) => {
    const out = [];
    for (const c of el(row, 'c')) {
      const type = c.getAttribute('t');
      const value = el(c, 'v')[0]?.textContent ?? '';
      const ref = c.getAttribute('r');
      out[ref ? column(ref) : out.length] = type === 's' ? shared[Number(value)] : type === 'inlineStr' ? textIn(c) : value;
    }
    return Array.from(out, (x) => x ?? '');
  }).filter((r) => r.some((c) => c.trim()));
}
