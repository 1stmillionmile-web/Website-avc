import ItemList from "@/components/ItemList";
import { getSignals } from "@/lib/data";

export default function SignalsPage() {
  const items = getSignals();
  return (
    <>
      <h1>Incubators & Grants</h1>
      <p className="sub">Mentions of IIT/IIM/IISc and other incubators, government grants (iDEX, BIRAC, RDI Fund…), accelerators and demo days, plus Product Hunt launches in Asha&apos;s sectors. Early-stage companies often show up here before they raise.</p>
      <ItemList items={items} facet="kind" options={["incubator", "grant", "accelerator", "launch"]} />
    </>
  );
}
