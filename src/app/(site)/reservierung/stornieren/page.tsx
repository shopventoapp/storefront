import { ReservationCancel } from "@/components/reservation-cancel";
import { pageMetadata } from "@/lib/metadata";
export const metadata = pageMetadata("/reservierung/stornieren");
export default function Page() {
  return <ReservationCancel />;
}
