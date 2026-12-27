import { useEffect, useRef } from "react";

// "/" goes to the search box, j and k move through the list, Escape closes
// the details. Returns a ref for the details column.
export default function useLogKeys(logs, selected, setSelected) {
  const detailsRef = useRef(null);

  useEffect(() => {
    const onKey = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.target.closest?.("input, select, textarea")) {
        if (event.key === "Escape") event.target.blur();
        return;
      }

      if (event.key === "/") {
        event.preventDefault();
        document.getElementById("log-search")?.focus();
      } else if (event.key === "Escape") {
        setSelected(null);
      } else if ((event.key === "j" || event.key === "k") && logs.length) {
        const current = logs.findIndex((log) => log.id === selected?.id);
        const next =
          current === -1
            ? 0
            : Math.min(logs.length - 1, Math.max(0, current + (event.key === "j" ? 1 : -1)));

        setSelected(logs[next]);
        document.querySelector(`[data-log-id="${logs[next].id}"]`)?.focus();
      }
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [logs, selected, setSelected]);

  return detailsRef;
}
