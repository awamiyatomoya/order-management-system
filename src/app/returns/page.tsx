import { OrderWorkbench } from "@/components/order-workbench";
import { getOrderWorkbenchInitialData } from "@/lib/supabase/read-order-data";

export const dynamic = "force-dynamic";

export default async function ReturnsPage() {
  const initialData = await getOrderWorkbenchInitialData("returns");

  return <OrderWorkbench initialData={initialData} view="returns" />;
}
