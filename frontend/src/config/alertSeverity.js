import { Info, OctagonAlert, TriangleAlert } from "lucide-react";

// The icon shapes differ, so severity never depends on color alone.
export const severityConfig = {
  critical: {
    label: "Critical",
    Icon: OctagonAlert,
    badge: "bg-red-950/40 text-red-300 border border-red-500",
    text: "text-red-400"
  },

  warning: {
    label: "Warning",
    Icon: TriangleAlert,
    badge: "bg-amber-950/40 text-amber-300 border border-amber-500",
    text: "text-amber-400"
  },

  info: {
    label: "Info",
    Icon: Info,
    badge: "bg-[#0f0f0f] text-gray-300 border border-[#333]",
    text: "text-gray-300"
  }
};