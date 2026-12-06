import { describe, expect, it } from "vitest";
import {
  MAX_NAME_LENGTH,
  cleanName,
  decodeCsv,
  detectListFormat,
  namesFromRows,
  parseCsv,
  parseNameList,
  parseXlsx
} from "./personalization";

const encoder = new TextEncoder();

// --- мінімальний XLSX без залежностей: zip зі способом «stored» ---------------------

const CRC_TABLE = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStored(files: Record<string, string>): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    const entry = new Uint8Array(46 + nameBytes.length);
    const ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true);
    ev.setUint16(4, 20, true);
    ev.setUint16(6, 20, true);
    ev.setUint32(16, crc, true);
    ev.setUint32(20, data.length, true);
    ev.setUint32(24, data.length, true);
    ev.setUint16(28, nameBytes.length, true);
    ev.setUint32(42, offset, true);
    entry.set(nameBytes, 46);

    parts.push(local, data);
    central.push(entry);
    offset += local.length + data.length;
  }

  const centralSize = central.reduce((sum, item) => sum + item.length, 0);
  const end = new Uint8Array(22);
  const dv = new DataView(end.buffer);
  dv.setUint32(0, 0x06054b50, true);
  dv.setUint16(8, central.length, true);
  dv.setUint16(10, central.length, true);
  dv.setUint32(12, centralSize, true);
  dv.setUint32(16, offset, true);

  const all = [...parts, ...central, end];
  const result = new Uint8Array(all.reduce((sum, item) => sum + item.length, 0));
  let position = 0;
  for (const item of all) {
    result.set(item, position);
    position += item.length;
  }
  return result;
}

function xlsxWith(values: (string | null)[]): Uint8Array {
  const rows = values
    .map((value, index) =>
      value === null
        ? ""
        : `<row r="${index + 1}"><c r="A${index + 1}" t="inlineStr"><is><t>${value}</t></is></c></row>`
    )
    .join("");
  return zipStored({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`
  });
}

describe("cleanName", () => {
  it("collapses whitespace and drops control and zero-width characters", () => {
    expect(cleanName("  Олена\t​Коваль \u0007 ")).toBe("Олена Коваль");
  });

  it("keeps Ukrainian letters, apostrophes and hyphens", () => {
    expect(cleanName("Мар'яна Ґудзь-Їжак")).toBe("Мар'яна Ґудзь-Їжак");
  });
});

describe("namesFromRows", () => {
  it("takes the first column and skips a header row", () => {
    const parsed = namesFromRows([["Ім'я", "Email"], ["Андрій", "a@x"], ["Олена", "o@x"]]);
    expect(parsed.names).toEqual(["Андрій", "Олена"]);
    expect(parsed.errors).toEqual([]);
  });

  it("does not treat a real name as a header", () => {
    expect(namesFromRows([["Назар"], ["Ірина"]]).names).toEqual(["Назар", "Ірина"]);
  });

  it("reports empty rows inside the list with spreadsheet row numbers", () => {
    const parsed = namesFromRows([["Ім'я"], ["Андрій"], [""], ["Олена"], [null], ["Іван"]]);
    expect(parsed.names).toEqual(["Андрій", "Олена", "Іван"]);
    expect(parsed.errors).toEqual([
      { row: 3, message: "Порожній рядок" },
      { row: 5, message: "Порожній рядок" }
    ]);
  });

  it("ignores empty rows after the last name", () => {
    const parsed = namesFromRows([["Андрій"], ["Олена"], [""], [""]]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.names).toHaveLength(2);
  });

  it("rejects names that are too long but counts them", () => {
    const long = "а".repeat(MAX_NAME_LENGTH + 1);
    const parsed = namesFromRows([["Андрій"], [long]]);
    expect(parsed.names).toEqual(["Андрій"]);
    expect(parsed.totalNames).toBe(2);
    expect(parsed.errors).toEqual([
      { row: 2, message: `Ім'я довше за ${MAX_NAME_LENGTH} символів` }
    ]);
  });

  it("stringifies numeric cells", () => {
    expect(namesFromRows([[7], [42]]).names).toEqual(["7", "42"]);
  });

  it("returns nothing for an empty table", () => {
    expect(namesFromRows([])).toEqual({ names: [], errors: [], totalNames: 0 });
  });
});

describe("parseCsv", () => {
  it("handles BOM, CRLF and quoted values", () => {
    const parsed = parseCsv("﻿Ім'я,Група\r\n\"Коваль, Олена\",A\r\nІван,B\r\n");
    expect(parsed.names).toEqual(["Коваль, Олена", "Іван"]);
  });

  it("detects the semicolon delimiter used by Ukrainian Excel", () => {
    expect(parseCsv("Ім'я;Група\nАндрій;A\nОлена;B").names).toEqual(["Андрій", "Олена"]);
  });

  it("flags blank lines in the middle", () => {
    const parsed = parseCsv("Андрій\n\nОлена\n");
    expect(parsed.names).toEqual(["Андрій", "Олена"]);
    expect(parsed.errors).toEqual([{ row: 2, message: "Порожній рядок" }]);
  });
});

describe("decodeCsv", () => {
  it("reads UTF-8", () => {
    expect(decodeCsv(encoder.encode("Їжак"))).toBe("Їжак");
  });

  it("falls back to windows-1251 for Excel exports", () => {
    // «Іван» у windows-1251: І=0xB2, в=0xE2, а=0xE0, н=0xED.
    expect(decodeCsv(new Uint8Array([0xb2, 0xe2, 0xe0, 0xed]))).toBe("Іван");
  });
});

describe("detectListFormat", () => {
  it("recognises xlsx by the zip signature and text as csv", () => {
    expect(detectListFormat(xlsxWith(["a"]))).toBe("xlsx");
    expect(detectListFormat(encoder.encode("a\nb"))).toBe("csv");
  });

  it("rejects binary data", () => {
    expect(detectListFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))).toBeNull();
  });
});

describe("parseXlsx", () => {
  it("reads the first column of the first sheet", async () => {
    const parsed = await parseXlsx(xlsxWith(["Ім'я", "Андрій", "Олена", "Іван"]));
    expect(parsed.names).toEqual(["Андрій", "Олена", "Іван"]);
    expect(parsed.errors).toEqual([]);
  });

  it("reports gaps with their row numbers", async () => {
    const parsed = await parseXlsx(xlsxWith(["Андрій", null, "Олена"]));
    expect(parsed.names).toEqual(["Андрій", "Олена"]);
    expect(parsed.errors).toEqual([{ row: 2, message: "Порожній рядок" }]);
  });
});

describe("parseNameList", () => {
  it("dispatches by content", async () => {
    expect((await parseNameList(encoder.encode("Андрій\nОлена"))).names).toHaveLength(2);
    expect((await parseNameList(xlsxWith(["Андрій"]))).names).toEqual(["Андрій"]);
  });

  it("throws for unsupported content", async () => {
    await expect(parseNameList(new Uint8Array([0, 1, 2]))).rejects.toThrow("UNSUPPORTED_LIST_FORMAT");
  });
});
