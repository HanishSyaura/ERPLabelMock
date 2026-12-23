import type { ReactNode } from "react";
import { CardFacts, Num, Th } from "./card-fields";
import { ProcessFactsTable } from "./card-process";
import { SPEC_GROUPS, specValue, type CardSpec, type ProcessDetailRow } from "./product-api";

export interface ReviewLine {
  key: string;
  /** Not known for a line that is added on Create. */
  sonCode: string | null;
  materialCode: string;
  description: string;
  quantity: string;
  uom: string;
  manualQpa: string;
}

const Empty = () => <span className="font-normal text-muted">Not filled in</span>;
const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="min-w-0 border-t border-line pt-4 first:border-0 first:pt-0">
    <h3 className="mb-3 text-[0.9375rem] font-semibold">{title}</h3>
    {children}
  </section>
);

/** Last step of New Master Card: everything entered, and what is still empty (user request 2026-12-23). */
export function OnboardingReview({ partCode, lines, part, spec, colour, routine, steps, process }: {
  partCode: string;
  lines: ReviewLine[];
  part: { description: string; uom: string; category?: string; group?: string; pcsPerRoll: string; packQty: string };
  spec: Record<string, string>;
  colour: string;
  routine: string;
  steps: { seq: number; process: string }[];
  process: ProcessDetailRow[];
}) {
  const text = (v: string | undefined) => (v?.trim() ? v : <Empty />);
  const field = (key: keyof CardSpec, span: 1 | 2 | 4 = 1) => {
    const f = SPEC_GROUPS.flatMap((g) => g.fields).find((x) => x.key === key)!;
    return { label: f.label, value: spec[key]?.trim() ? specValue(f, spec[key]) : <Empty />, span };
  };
  return (
    <div className="space-y-5">
      <Section title="Part">
        <CardFacts
          items={[
            { label: "Part Code", value: partCode, span: 1 },
            { label: "Description", value: text(part.description), span: 1 },
            { label: "Part Category", value: text(part.category), span: 1 },
            { label: "Part Group", value: text(part.group), span: 1 },
            { label: "Part UOM", value: part.uom, span: 1 },
            { label: "Pcs per roll", value: text(part.pcsPerRoll), span: 1 },
            { label: "Rolls per pack", value: text(part.packQty), span: 1 },
          ]}
        />
      </Section>
      <Section title={`Component Codes (${lines.length})`}>
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <Th>Component Code</Th>
                <Th>Material</Th>
                <Th>Description</Th>
                <Th right>BOM qty</Th>
                <Th>UOM</Th>
                <Th right>Manual QPA</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {lines.map((l) => (
                <tr key={l.key}>
                  <td className="px-2 py-2">{l.sonCode ?? <span className="text-muted">Given on create</span>}</td>
                  <td className="px-2 py-2 font-medium">{l.materialCode}</td>
                  <td className="px-2 py-2">{l.description}</td>
                  <Num v={l.quantity || null} />
                  <td className="px-2 py-2">{l.uom || "—"}</td>
                  <Num v={l.manualQpa || null} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="Header">
        <CardFacts items={[field("labelHeightMm"), field("labelWidthMm"), field("customerCode"), field("customerPartCode"), field("endUser")]} />
      </Section>
      <Section title="AFRF-CS – Product Specification">
        <CardFacts
          items={[
            field("afrfMaterial", 4),
            field("packingInstruction", 2),
            field("afrfForm"),
            { label: "Color", value: text(colour), span: 1 },
            field("supplierCode"),
            field("winding", 2),
            field("afrfRemark", 4),
          ]}
        />
      </Section>
      <Section title="Die Cut Spec">
        <CardFacts items={[field("dieRef"), field("sampleCount"), field("feedLengthMm"), field("feedUps"), field("actualUps")]} />
      </Section>
      <Section title="Process Detail">
        <CardFacts items={[{ label: "Routine Code", value: text(routine), span: 4 }]} />
        {steps.length > 0 && (
          <div className="mt-4">
            <ProcessFactsTable steps={steps} rows={process} />
          </div>
        )}
      </Section>
    </div>
  );
}
