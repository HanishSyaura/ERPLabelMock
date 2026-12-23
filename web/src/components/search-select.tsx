import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Input } from "./ui";

export interface SearchOption {
  /** What is stored. */
  value: string;
  label: string;
  hint?: string;
}

/**
 * The one search box for choosing from a master. The list opens on focus and
 * narrows while typing. `freeText`: what is typed is kept as it is (a
 * specification without a code); otherwise only a record of the list counts,
 * and leaving with other text puts the last choice back. `onSearch`: the
 * caller searches on the server; without it the options are filtered here.
 */
export function SearchSelect({
  value,
  onChange,
  options,
  loading,
  freeText,
  onSearch,
  placeholder = "Search or choose…",
  emptyText = "No match.",
  className,
  disabled,
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  options: SearchOption[];
  loading?: boolean;
  freeText?: boolean;
  onSearch?: (text: string) => void;
  placeholder?: string;
  emptyText?: string;
  className?: string;
  disabled?: boolean;
  maxLength?: number;
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  /** Text being typed; null = show the current value. */
  const [text, setText] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);

  const chosen = options.find((o) => o.value === value);
  const shown = text ?? (freeText ? value : (chosen?.label ?? value));
  const term = (text ?? "").trim().toLowerCase();
  const rows = onSearch || !term ? options : options.filter((o) => `${o.label} ${o.hint ?? ""}`.toLowerCase().includes(term));

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const close = () => {
    setOpen(false);
    setText(null);
    setActive(-1);
  };
  const pick = (o: SearchOption) => {
    onChange(o.value);
    close();
  };
  const show = () => {
    if (disabled || open) return;
    setOpen(true);
    onSearch?.(freeText ? value : "");
  };
  const type = (v: string) => {
    setText(v);
    setOpen(true);
    setActive(-1);
    onSearch?.(v);
    if (freeText || !v) onChange(v);
  };
  const leave = () => {
    // A code typed in full counts as chosen.
    const exact = !freeText && term ? options.find((o) => o.value.toLowerCase() === term) : undefined;
    if (exact) pick(exact);
    else close();
  };

  return (
    <div className="relative min-w-0">
      <Input
        {...rest}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        className={cn("pr-9", className)}
        placeholder={placeholder}
        value={shown}
        onFocus={(e) => {
          if (!freeText) e.currentTarget.select();
          show();
        }}
        onClick={show}
        onBlur={leave}
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) return show();
            setActive((a) => (e.key === "ArrowDown" ? Math.min(a + 1, rows.length - 1) : Math.max(a - 1, 0)));
          } else if (e.key === "Enter" && open) {
            const o = rows[active] ?? (!freeText && term && rows.length === 1 ? rows[0] : undefined);
            if (o || !freeText) e.preventDefault();
            if (o) pick(o);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      />
      <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
      {open && (
        <ul ref={list} id={listId} role="listbox" className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-md edge bg-surface py-1 shadow-lg">
          {rows.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o.value === value}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn("cursor-pointer px-3 py-1.5 text-sm", i === active && "bg-primary-soft")}
            >
              <span className={cn(o.value === value && "font-medium")}>{o.label}</span>
              {o.hint && <span className="block truncate text-xs text-muted">{o.hint}</span>}
            </li>
          ))}
          {!rows.length && <li className="px-3 py-2 text-sm text-muted">{loading ? "Searching…" : emptyText}</li>}
        </ul>
      )}
    </div>
  );
}
