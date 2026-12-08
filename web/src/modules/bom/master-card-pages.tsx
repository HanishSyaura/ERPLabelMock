import { PrintDocumentButton } from "@/modules/documents/print-dialog";
import { Link, useParams } from "react-router";
import { ErrorState, LoadingState, PageHeader } from "@/components/common";
import { Button } from "@/components/ui";
import { useProduct } from "./product-api";
import { MasterCardPanel } from "./product-detail-page";

/** Master Card › one part. */
export function MasterCardPage() {
  const { id = "" } = useParams();
  const product = useProduct(id);
  if (product.isPending) return <LoadingState />;
  if (product.error) return <ErrorState error={product.error} onRetry={() => void product.refetch()} />;
  const p = product.data;
  return (
    <>
      <PageHeader
        title={`${p.productCode} – Master Card`}
        description={p.name}
        crumbs={[{ label: "Master Card", to: "/bom" }, { label: p.productCode }]}
        actions={
          <>
            {(p.released || p.draft) && <PrintDocumentButton type="MASTER_CARD" id={p.id} />}
            <Link to={`/bom/${p.fatherCode.id}`}>
              <Button>Father Code &amp; Son Codes ({p.fatherCode.fatherCode})</Button>
            </Link>
            <Link to={`/master-data/part-master/${p.part.id}`}>
              <Button>Part Master</Button>
            </Link>
          </>
        }
      />
      <MasterCardPanel productId={p.id} />
    </>
  );
}
