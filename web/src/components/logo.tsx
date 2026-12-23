import { cn } from "@/lib/utils";

/** Name of the app; the logo files are in web/public/logo. */
export const APP_NAME = "Zora Pro ERP";

/** The logo with its name, dark or light to suit the theme. `onColour` = on a coloured panel, always light. */
export function Logo({ onColour, className }: { onColour?: boolean; className?: string }) {
  if (onColour) return <img src="/logo/zora-pro-erp-dark.svg" alt={APP_NAME} className={cn("w-auto", className)} />;
  return (
    <>
      <img src="/logo/zora-pro-erp.svg" alt={APP_NAME} className={cn("logo-light w-auto", className)} />
      <img src="/logo/zora-pro-erp-dark.svg" alt={APP_NAME} className={cn("logo-dark w-auto", className)} />
    </>
  );
}

export const LogoIcon = ({ className }: { className?: string }) => <img src="/logo/zora-app-icon.svg" alt={APP_NAME} className={className} />;
