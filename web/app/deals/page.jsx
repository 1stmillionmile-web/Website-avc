import DealsTable from "@/components/DealsTable";
import { getDeals, getSectorNames } from "@/lib/data";
import { isDay } from "@/components/format";

export default async function DealsPage({ searchParams }) {
  const sp = await searchParams;
  const deals = getDeals();
  return (
    <>
      <h1>VC Deals</h1>
      <p className="sub">Funding rounds from the last 14 days ({deals.length}), newest first. Older rounds are removed automatically. Amounts are converted to ₹ Cr by code; &quot;check&quot; means the number was not found in the headline.</p>
      <DealsTable deals={deals} sectors={getSectorNames()} initialFrom={isDay(sp?.from) ? sp.from : ""} initialTo={isDay(sp?.to) ? sp.to : ""} />
    </>
  );
}
