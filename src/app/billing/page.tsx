import { OrderWorkbench } from "@/components/order-workbench";
import { getOrderWorkbenchInitialData } from "@/lib/supabase/read-order-data";

export const dynamic = "force-dynamic";

export default async function BillingPage() {
  const initialData = await getOrderWorkbenchInitialData("billing");

  return <OrderWorkbench initialData={initialData} view="billing" />;
}
