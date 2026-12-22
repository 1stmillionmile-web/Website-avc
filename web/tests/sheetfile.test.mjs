// Run from web/:  node --test tests/sheetfile.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { readXlsx, guessLayout, linkedinUrl } from "../components/stealth/sheetfile.js";

const URL1 = "https://www.linkedin.com/in/test-person";
const cell = (ref, v) => `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;

function book(linkCell, { hyperlinks = "", rels = "" } = {}) {
  const files = {
    "xl/workbook.xml": `<workbook><sheets><sheet name="People" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1">${cell("A1", "Name")}${cell("B1", "LinkedIn")}</row>` +
      `<row r="2">${cell("A2", "Test Person")}${linkCell}</row></sheetData>${hyperlinks}</worksheet>`,
    ...(rels ? { "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships>${rels}</Relationships>` } : {}),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}
const read = (bytes) => {
  const { rows } = readXlsx(bytes)[0];
  return { value: rows[1][1], url: linkedinUrl(rows[1][guessLayout(rows).linkedin]) };
};
const link = (target) => ({
  hyperlinks: `<hyperlinks><hyperlink ref="B2" r:id="rId7"/></hyperlinks>`,
  rels: `<Relationship Id="rId7" Target="${target}" TargetMode="External"/>`,
});

test("visible address is read", () => assert.equal(read(book(cell("B2", URL1))).url, URL1));

test("address hidden behind a word is read", () =>
  assert.equal(read(book(cell("B2", "LinkedIn"), link(URL1))).url, URL1));

test("address in an Excel HYPERLINK formula is read", () =>
  assert.equal(read(book(`<c r="B2" t="str"><f>HYPERLINK("${URL1}","LinkedIn")</f><v>LinkedIn</v></c>`)).url, URL1));

test("other hidden links leave the text alone", () =>
  assert.deepEqual(read(book(cell("B2", "Website"), link("https://example.com"))), { value: "Website", url: "" }));

test("a company page is not a founder profile", () =>
  assert.equal(read(book(cell("B2", "LinkedIn"), link("https://www.linkedin.com/company/acme"))).url, ""));
