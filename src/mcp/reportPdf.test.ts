import assert from "node:assert/strict";
import test from "node:test";
import { renderDiagnosticPdf } from "./reportPdf.js";

test("diagnostic PDF renders long findings and Unicode as a complete paginated attachment", async () => {
  const markdown = [
    "# HTTPS certificate — café.example",
    "",
    ...Array.from({ length: 150 }, (_, index) => `- Finding ${index + 1}: ≤ 14 days left. Check the publisher’s certificate; evidence is directional.`),
    "",
    "## Limitations",
    "This public scan does not establish revenue loss. FINAL FINDING END.",
  ].join("\n");
  const pdf = await renderDiagnosticPdf({ title: "HTTPS certificate check", domain: "café.example", markdown });
  const source = pdf.toString("latin1");
  assert.ok(source.startsWith("%PDF-"));
  assert.match(source, /%%EOF\s*$/);
  assert.ok((source.match(/\/Type \/Page\b/g) ?? []).length >= 3);
  assert.match(source, /\/ToUnicode\b/);
  assert.doesNotMatch(source, /\/JavaScript\b|\/OpenAction\b|\/URI\b/);
  assert.ok(pdf.length < 5 * 1024 * 1024);
});

test("diagnostic PDF rejects oversized, empty, or unsupported findings instead of truncating evidence", async () => {
  const base = { title: "Publisher revenue diagnostic", domain: "example.com" };
  await assert.rejects(renderDiagnosticPdf({ ...base, markdown: "a".repeat(100_001) }), /100000 characters/);
  await assert.rejects(renderDiagnosticPdf({ ...base, markdown: "a".repeat(2_001) }), /unbroken text/);
  await assert.rejects(renderDiagnosticPdf({ ...base, markdown: " \n " }), /Report findings/);
  await assert.rejects(renderDiagnosticPdf({ ...base, markdown: "Evidence \u{10FFFF}" }), /unsupported character U\+10FFFF/);
  await assert.rejects(renderDiagnosticPdf({ ...base, markdown: "finding\u0000hidden" }), /unsupported character U\+0/);
  await assert.rejects(renderDiagnosticPdf({ ...base, markdown: Array(10_000).fill("finding").join("\n") }), /page limit/);
});
