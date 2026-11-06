import { existsSync, readFileSync } from "node:fs";
import PDFDocument from "pdfkit";

export interface DiagnosticPdfReport {
  title: string;
  domain: string;
  markdown: string;
}

const MAX_REPORT_CHARACTERS = 100_000;
const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 100;
let font: Buffer | undefined;
let supportedCharacters: Set<number> | undefined;

function loadFont(): void {
  if (font && supportedCharacters) return;
  const builtAssets = new URL("../assets/report-fonts/", import.meta.url);
  const assets = existsSync(builtAssets) ? builtAssets : new URL("../../assets/report-fonts/", import.meta.url);
  font = readFileSync(new URL("DejaVuSans.ttf", assets));
  supportedCharacters = new Set(JSON.parse(readFileSync(new URL("DejaVuSans.codepoints.json", assets), "utf8")) as number[]);
}

function validateText(value: string, label: string, maximum: number): void {
  if (!value.trim() || value.length > maximum) {
    throw new Error(`${label} must contain between 1 and ${maximum} characters; PDF was not generated.`);
  }
  if (/\S{2001}/u.test(value)) {
    throw new Error("Report contains unbroken text longer than 2000 characters; PDF was not generated.");
  }
  for (const character of value) {
    if (character === "\n" || character === "\r" || character === "\t") continue;
    const codePoint = character.codePointAt(0)!;
    if (codePoint < 0x20 || codePoint === 0x7f || !supportedCharacters!.has(codePoint)) {
      throw new Error(`Report contains unsupported character U+${codePoint.toString(16).toUpperCase()}; PDF was not generated.`);
    }
  }
}

/** Render the diagnostic's existing findings, without fetching assets or creating files. */
export async function renderDiagnosticPdf(report: DiagnosticPdfReport): Promise<Buffer> {
  loadFont();
  validateText(report.title, "Report title", 200);
  validateText(report.domain, "Report domain", 253);
  validateText(report.markdown, "Report findings", MAX_REPORT_CHARACTERS);

  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: "A4",
      margins: { top: 48, right: 48, bottom: 48, left: 48 },
      bufferPages: true,
      info: { Title: report.title, Author: "Sulvo", Subject: `Public website diagnostic: ${report.domain}` },
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let pages = 1;
    document.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_PDF_BYTES) {
        document.destroy(new Error("Diagnostic PDF exceeds the attachment size limit; PDF was not generated."));
        return;
      }
      chunks.push(chunk);
    });
    document.once("error", reject);
    document.once("end", () => resolve(Buffer.concat(chunks)));
    document.on("pageAdded", () => {
      if (++pages > MAX_PAGES) throw new Error("Diagnostic PDF exceeds the page limit; PDF was not generated.");
    });

    try {
      document.font(font!).fillColor("#12614C").fontSize(12).text("SULVO | DIAGNOSTIC REPORT");
      document.moveDown(0.6).fillColor("#172922").fontSize(21).text(report.title);
      document.moveDown(0.3).fillColor("#46524D").fontSize(11).text(report.domain);
      document.moveDown(0.8);

      for (const line of report.markdown.replace(/\r\n?/g, "\n").split("\n")) {
        if (!line.trim()) {
          if (document.y < document.page.height - document.page.margins.bottom - 20) document.moveDown(0.35);
          continue;
        }
        const heading = /^(#{1,6})\s+(.+)$/.exec(line);
        if (heading) {
          if (document.y > document.page.height - document.page.margins.bottom - 75) document.addPage();
          document.moveDown(0.3).fillColor("#12614C").fontSize(heading[1].length < 3 ? 14 : 12);
          document.text(heading[2], { lineGap: 2 });
          document.moveDown(0.25);
        } else {
          document.fillColor("#172922").fontSize(10).text(line.replace(/\t/g, "    "), { lineGap: 2 });
        }
      }

      const range = document.bufferedPageRange();
      for (let page = 0; page < range.count; page++) {
        document.switchToPage(page);
        document.fillColor("#65716B").fontSize(8).text(
          `Sulvo diagnostic report | Page ${page + 1} of ${range.count}`,
          48,
          document.page.height - 30,
          { lineBreak: false },
        );
      }
      document.end();
    } catch (error) {
      document.destroy(error instanceof Error ? error : new Error("Diagnostic PDF could not be generated."));
    }
  });
}
