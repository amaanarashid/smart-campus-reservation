"use client";

import { useSyncExternalStore } from "react";
import { Toaster } from "sonner";

/**
 * The app's toasts, following the light/dark theme (usability review O4: they
 * stayed light in dark mode). The theme lives as the `dark` class on <html>
 * (theme-toggle.tsx), so watch that class.
 */
function subscribe(onChange: () => void) {
  const obs = new MutationObserver(onChange);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => obs.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

export default function AppToaster() {
  const dark = useSyncExternalStore(subscribe, isDark, () => false);
  // top-center: on phones a bottom toast covered the suggestion cards it was announcing
  return <Toaster richColors position="top-center" theme={dark ? "dark" : "light"} />;
}
