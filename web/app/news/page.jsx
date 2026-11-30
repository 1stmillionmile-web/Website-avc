import ItemList from "@/components/ItemList";
import { getNews, getSectorNames } from "@/lib/data";

export default function NewsPage() {
  const items = getNews();
  return (
    <>
      <h1>Sector News</h1>
      <p className="sub">Industry headlines in Asha&apos;s sectors (titles and links only, tagged by keyword rules, no AI). Kept 90 days.</p>
      <ItemList items={items} facet="sectors" options={getSectorNames().filter((s) => s !== "Other")} />
    </>
  );
}
