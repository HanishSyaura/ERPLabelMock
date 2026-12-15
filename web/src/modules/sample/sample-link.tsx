import { FlaskConical } from "lucide-react";
import { LinkButton } from "@/components/ui";
import type { SampleLink } from "@/modules/planning/api";

/** On a sample's order and Job Order: back to its Sample Request. */
export function SampleNotice({ sample }: { sample: SampleLink }) {
  return (
    <LinkButton to={`/sample/sample-request/${sample.requestId}`}>
      <FlaskConical className="size-4" aria-hidden />
      Sample {sample.requestNo}, round {sample.roundNo}
    </LinkButton>
  );
}
