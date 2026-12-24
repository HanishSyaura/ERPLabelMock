import { createContext } from "react";

/** True inside the handheld app. The same forms also run in the web user journeys, without its fixed bars and sounds. */
export const InHandheld = createContext(false);
