// Stealth Founders: uploaded sheets fill in from LinkedIn a few a day; mark Yes/No; download as Excel.
// Data lives in the private repo avc-stealth-data; this page only reads it through /api/stealth after a passcode.
import { Lato, Oswald } from "next/font/google";
import StealthBoard from "@/components/stealth/StealthBoard";

const heading = Oswald({ subsets: ["latin"], weight: ["500", "700"], variable: "--font-heading" });
const body = Lato({ subsets: ["latin"], weight: ["400", "700"], style: ["normal", "italic"], variable: "--font-body" });

export const metadata = { title: "Stealth Founders · Startup Radar" };

export default function StealthPage() {
  return (
    <div className={`${heading.variable} ${body.variable}`}>
      <h1>Stealth Founders</h1>
      <p className="sub">Founders building in stealth (from Tracxn). LinkedIn details fill in automatically from Firecrawl, top of the sheet first; mark each one Yes, No or Track for Asha.</p>
      <StealthBoard />
    </div>
  );
}
