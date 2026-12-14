import { useParams } from "react-router";
import { MasterCardPanel } from "./product-detail-page";

/** Master Card › one part. */
export function MasterCardPage() {
  const { id = "" } = useParams();
  return <MasterCardPanel key={id} productId={id} />;
}
