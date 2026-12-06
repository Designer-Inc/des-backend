import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { fontConfig } from "../config/fonts";
import { formatDate, formatMoney, groupIban, type SellerRequisites } from "./invoice";

export interface InvoicePayer {
  legalName: string;
  companyName: string;
  taxId: string;
  iban: string;
  bankName: string;
  legalAddress: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
}

export interface InvoiceLine {
  position: number;
  name: string;
  quantity: number;
  unitPriceMinor: number;
  discountPercent: number;
  lineTotalMinor: number;
}

export interface InvoicePdfData {
  number: string;
  orderNumber: string;
  issuedAt: string;
  dueAt: string;
  currency: string;
  seller: SellerRequisites | null;
  payer: InvoicePayer;
  lines: InvoiceLine[];
  subtotalMinor: number;
  discountMinor: number;
  deliveryMinor: number;
  totalMinor: number;
}

export interface InvoiceFonts {
  regular: Uint8Array;
  bold: Uint8Array;
}

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 40;
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.4, 0.4, 0.4);
const RULE = rgb(0.8, 0.8, 0.8);

/** Переносить рядок за шириною; слово довше за ширину розрізається за символами. */
export function wrapText(
  text: string,
  measure: (value: string) => number,
  maxWidth: number
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = current ? `${current} ${word}` : word;
      if (measure(candidate) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) lines.push(current);
      current = "";
      let rest = word;
      while (measure(rest) > maxWidth && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && measure(rest.slice(0, cut)) > maxWidth) cut -= 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      current = rest;
    }
    lines.push(current);
  }
  return lines;
}

export async function loadInvoiceFonts(
  assetsBaseUrl: string,
  fetchFont: (url: string) => Promise<Uint8Array> = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`FONT_FETCH_${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
): Promise<InvoiceFonts> {
  const inter = fontConfig(assetsBaseUrl).find((font) => font.id === "inter");
  const regular = inter?.files.find((file) => file.weight === 400 && file.style === "normal");
  const bold = inter?.files.find((file) => file.weight === 700 && file.style === "normal");
  if (!regular || !bold) throw new Error("FONT_NOT_FOUND");
  const [regularBytes, boldBytes] = await Promise.all([fetchFont(regular.url), fetchFont(bold.url)]);
  return { regular: regularBytes, bold: boldBytes };
}

export async function renderInvoicePdf(
  data: InvoicePdfData,
  fonts: InvoiceFonts
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Рахунок-фактура ${data.number}`);
  pdf.setProducer("Дизайнер");
  pdf.setCreator("Дизайнер");
  pdf.setCreationDate(new Date(data.issuedAt));

  const regular = await pdf.embedFont(fonts.regular, { subset: false });
  const bold = await pdf.embedFont(fonts.bold, { subset: false });

  let page = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;

  const widthOf = (font: PDFFont, size: number) => (value: string) =>
    font.widthOfTextAtSize(value, size);

  const text = (
    target: PDFPage,
    value: string,
    x: number,
    baseline: number,
    options: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb>; right?: boolean } = {}
  ) => {
    const font = options.font ?? regular;
    const size = options.size ?? 10;
    const width = font.widthOfTextAtSize(value, size);
    target.drawText(value, {
      x: options.right ? x - width : x,
      y: baseline,
      size,
      font,
      color: options.color ?? INK
    });
  };

  /** Абзац у межах колонки; повертає нову координату y під ним. */
  const paragraph = (
    value: string,
    x: number,
    top: number,
    maxWidth: number,
    options: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb> } = {}
  ) => {
    const font = options.font ?? regular;
    const size = options.size ?? 10;
    const lineHeight = size * 1.35;
    let cursor = top;
    for (const line of wrapText(value, widthOf(font, size), maxWidth)) {
      cursor -= lineHeight;
      text(page, line, x, cursor, { ...options, font, size });
    }
    return cursor;
  };

  // --- Шапка ---
  text(page, `Рахунок-фактура № ${data.number}`, MARGIN, y - 16, { font: bold, size: 18 });
  y -= 36;
  text(page, `від ${formatDate(data.issuedAt)}`, MARGIN, y - 10, { color: MUTED });
  text(page, `Оплатити до ${formatDate(data.dueAt)}`, PAGE.width - MARGIN, y - 10, {
    right: true,
    font: bold
  });
  y -= 18;
  text(page, `Замовлення ${data.orderNumber}`, MARGIN, y - 10, { color: MUTED });
  y -= 30;

  // --- Сторони ---
  const columnWidth = (PAGE.width - MARGIN * 2 - 24) / 2;
  const leftX = MARGIN;
  const rightX = MARGIN + columnWidth + 24;

  text(page, "ОТРИМУВАЧ", leftX, y - 9, { font: bold, size: 8, color: MUTED });
  text(page, "ПЛАТНИК", rightX, y - 9, { font: bold, size: 8, color: MUTED });
  y -= 14;

  let leftY = y;
  if (data.seller) {
    leftY = paragraph(data.seller.name, leftX, leftY, columnWidth, { font: bold });
    leftY = paragraph(`ЄДРПОУ/ІПН: ${data.seller.taxId}`, leftX, leftY, columnWidth);
    leftY = paragraph(`IBAN: ${groupIban(data.seller.iban)}`, leftX, leftY, columnWidth);
    leftY = paragraph(data.seller.bankName, leftX, leftY, columnWidth);
    leftY = paragraph(data.seller.address, leftX, leftY, columnWidth, { color: MUTED });
  } else {
    // Реквізитів отримувача в налаштуваннях немає: не вигадуємо їх, а чесно повідомляємо.
    leftY = paragraph(
      "Реквізити отримувача надасть підтримка Дизайнера на запит.",
      leftX,
      leftY,
      columnWidth,
      { color: MUTED }
    );
  }

  let rightY = y;
  rightY = paragraph(data.payer.legalName, rightX, rightY, columnWidth, { font: bold });
  rightY = paragraph(`ЄДРПОУ/ІПН: ${data.payer.taxId}`, rightX, rightY, columnWidth);
  rightY = paragraph(data.payer.legalAddress, rightX, rightY, columnWidth);
  rightY = paragraph(
    `${data.payer.contactName}, ${data.payer.contactPhone}`,
    rightX,
    rightY,
    columnWidth,
    { color: MUTED }
  );
  rightY = paragraph(data.payer.contactEmail, rightX, rightY, columnWidth, { color: MUTED });

  y = Math.min(leftY, rightY) - 22;

  // --- Таблиця ---
  const tableWidth = PAGE.width - MARGIN * 2;
  // Праві краї числових колонок; назва займає все місце ліворуч від «К-сть».
  const cols = {
    no: MARGIN,
    name: MARGIN + 26,
    qty: MARGIN + tableWidth - 225,
    price: MARGIN + tableWidth - 145,
    discount: MARGIN + tableWidth - 85,
    sum: MARGIN + tableWidth
  };
  const nameWidth = cols.qty - 30 - cols.name - 8;

  const header = () => {
    text(page, "№", cols.no, y - 9, { font: bold, size: 8, color: MUTED });
    text(page, "Найменування", cols.name, y - 9, { font: bold, size: 8, color: MUTED });
    text(page, "К-сть", cols.qty, y - 9, { font: bold, size: 8, color: MUTED, right: true });
    text(page, "Ціна", cols.price, y - 9, { font: bold, size: 8, color: MUTED, right: true });
    text(page, "Знижка", cols.discount, y - 9, { font: bold, size: 8, color: MUTED, right: true });
    text(page, "Сума", cols.sum, y - 9, { font: bold, size: 8, color: MUTED, right: true });
    y -= 14;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: MARGIN + tableWidth, y },
      thickness: 0.7,
      color: RULE
    });
    y -= 4;
  };
  header();

  for (const line of data.lines) {
    const nameLines = wrapText(line.name, widthOf(regular, 10), nameWidth);
    const height = nameLines.length * 13.5 + 8;
    if (y - height < MARGIN + 150) {
      page = pdf.addPage([PAGE.width, PAGE.height]);
      y = PAGE.height - MARGIN;
      header();
    }
    const base = y - 13;
    text(page, String(line.position), cols.no, base);
    nameLines.forEach((chunk, index) => text(page, chunk, cols.name, base - index * 13.5));
    text(page, String(line.quantity), cols.qty, base, { right: true });
    text(page, formatMoney(line.unitPriceMinor, data.currency), cols.price, base, { right: true });
    text(page, line.discountPercent > 0 ? `${line.discountPercent}%` : "—", cols.discount, base, {
      right: true
    });
    text(page, formatMoney(line.lineTotalMinor, data.currency), cols.sum, base, { right: true });
    y -= height;
    page.drawLine({
      start: { x: MARGIN, y: y + 2 },
      end: { x: MARGIN + tableWidth, y: y + 2 },
      thickness: 0.4,
      color: RULE
    });
  }

  // --- Підсумки ---
  if (y < MARGIN + 150) {
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - MARGIN;
  }
  y -= 10;
  const total = (label: string, amount: number, strong = false) => {
    const font = strong ? bold : regular;
    const size = strong ? 12 : 10;
    text(page, label, cols.sum - 130, y - size, { font, size, right: true });
    text(page, formatMoney(amount, data.currency), cols.sum, y - size, { font, size, right: true });
    y -= size + 7;
  };
  total("Сума", data.subtotalMinor);
  if (data.discountMinor > 0) total("Знижка", -data.discountMinor);
  total("Доставка", data.deliveryMinor);
  y -= 2;
  total("До сплати", data.totalMinor, true);

  // --- Призначення платежу ---
  y -= 18;
  text(page, "ПРИЗНАЧЕННЯ ПЛАТЕЖУ", MARGIN, y - 9, { font: bold, size: 8, color: MUTED });
  y -= 14;
  y = paragraph(
    `Оплата за замовлення ${data.orderNumber} згідно з рахунком № ${data.number}`,
    MARGIN,
    y,
    tableWidth
  );

  return pdf.save();
}
