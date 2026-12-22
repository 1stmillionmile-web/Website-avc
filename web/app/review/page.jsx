// Final Review: the second round after the Stealth Founders tab. Upload the first-round Yes picks;
// a senior gives the final Yes/No on each card; download the same sheet plus one "Final Yes/No (by)" column.
// No LinkedIn lookups here. Data lives in the private repo avc-stealth-data (review/ folder).
import { Lato, Oswald } from "next/font/google";
import ReviewBoard from "@/components/stealth/ReviewBoard";

const heading = Oswald({ subsets: ["latin"], weight: ["500", "700"], variable: "--font-heading" });
const body = Lato({ subsets: ["latin"], weight: ["400", "700"], style: ["normal", "italic"], variable: "--font-body" });

export const metadata = { title: "Final Review · Startup Radar" };

export default function ReviewPage() {
  return (
    <div className={`${heading.variable} ${body.variable}`}>
      <h1>Final Review</h1>
      <p className="sub">The second round: upload the founders marked Yes in the first round, and a senior gives the final Yes, No or Track on each one.</p>
      <ReviewBoard />
    </div>
  );
}
