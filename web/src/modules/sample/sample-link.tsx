import { FlaskConical } from "lucide-react";
import { SHOW_SAMPLE } from "@/config/features";
import { LinkButton } from "@/components/ui";
import type { SampleLink } from "@/modules/planning/api";

/** On a sample's order and Job Order: back to its Sample Request. */
export function SampleNotice({ sample }: { sample: SampleLink }) {
  if (!SHOW_SAMPLE) return null;
  return (
    <LinkButton to={`/sample/sample-request/${sample.requestId}`}>
      <FlaskConical className="size-4" aria-hidden />
      Sample {sample.requestNo}, round {sample.roundNo}
    </LinkButton>
  );
}
