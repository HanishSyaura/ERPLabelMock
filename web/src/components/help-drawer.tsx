import { ChevronDown, Compass, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { JOURNEYS } from "@/config/navigation";
import { FLOW_GROUPS, SYSTEM_FLOWS } from "@/config/user-flows";

/** The user journeys in a panel on the right; Start opens the journey. */
export default function HelpDrawer({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label="Help" className="modal">
      <div className="fixed inset-y-3 right-3 flex w-96 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl border border-line bg-base-100 shadow-xl">
        <header className="flex shrink-0 items-start gap-3 edge-b p-4">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-action text-on-fill"><Compass className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <h2 className="font-display font-semibold tracking-tight">Help</h2>
            <p className="text-[0.8125rem] text-muted">User journeys take you through a job step by step.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-circle btn-sm" onClick={onClose} aria-label="Close help"><X className="size-4" /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <p className="flex gap-2 rounded-lg bg-base-200 p-3 text-[0.8125rem] text-muted">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" /> Nothing is saved for you. What you save in a journey is a real record, the same as on its own page.
          </p>
          <Link to={JOURNEYS.path} onClick={onClose} className="inline-block text-sm font-medium text-primary hover:underline">See all user journeys</Link>
          {FLOW_GROUPS.map((g, i) => {
            const flows = SYSTEM_FLOWS.filter((f) => f.group === g);
            return (
              <details key={g} open={i === 0} className="group rounded-xl border border-line">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                  <span className="flex-1">{g}</span>
                  <span className="text-xs font-normal text-muted">{flows.length} {flows.length === 1 ? "journey" : "journeys"}</span>
                  <ChevronDown className="size-4 text-muted transition-transform group-open:rotate-180" />
                </summary>
                <ul className="divide-y divide-line border-t border-line">
                  {flows.map((f) => (
                    <li key={f.id} className="flex items-center gap-3 px-3 py-2.5">
                      <f.icon className="size-4 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[0.8125rem] leading-snug font-semibold">{f.label}</span>
                        <span className="block text-xs text-muted">{f.who}, {f.steps.length} steps</span>
                      </span>
                      <Link to={`/flows/${f.id}`} onClick={onClose} className="btn btn-primary btn-sm" aria-label={`Start ${f.label}`}>Start</Link>
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </div>
      </div>
    </dialog>
  );
}
