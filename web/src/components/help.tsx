import { CircleHelp } from "lucide-react";
import { lazy, Suspense, useState } from "react";

const HelpDrawer = lazy(() => import("./help-drawer"));

/** Help in the header: the user journeys, from any page. */
export function HelpButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm gap-1.5 rounded-full px-2 font-medium" aria-haspopup="dialog" aria-label="Help" onClick={() => setOpen(true)}>
        <CircleHelp className="size-4" /> <span className="max-xl:hidden">Help</span>
      </button>
      {open && (
        <Suspense fallback={null}>
          <HelpDrawer onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
