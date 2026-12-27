import { useCallback, useEffect, useRef, useState } from "react";
import api from "../services/api";
import usePageVisible from "./usePageVisible";

const POLL_MS = 5000;
const EMPTY = { key: null, logs: [], nextCursor: null, error: "", loaded: false };

const messageFrom = (err) =>
  err?.response?.data?.message || "Failed to load logs.";

// Newest page of logs matching `params`.
// - Live: the next request is scheduled only after the previous one finishes.
// - Paused: nothing is polled. A filter change or refresh still loads once.
// - A failed refresh keeps the rows already shown and sets `error`.
export default function useLogs(params, live) {
  const key = JSON.stringify(params);
  const visible = usePageVisible();

  const [state, setState] = useState(EMPTY);
  const [nonce, setNonce] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadedRef = useRef("");
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    const request = `${nonce}|${key}`;
    const polling = live && visible;

    if (!polling && loadedRef.current === request) return undefined;

    const controller = new AbortController();
    let timer = null;

    const tick = async () => {
      try {
        const { data } = await api.get("/logs", {
          params: JSON.parse(key),
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        loadedRef.current = request;
        setState({
          key,
          logs: data.logs,
          nextCursor: data.nextCursor,
          error: "",
          loaded: true,
        });
      } catch (err) {
        if (controller.signal.aborted) return;

        console.error(err);
        setState((previous) => ({
          ...(previous.key === key ? previous : { ...EMPTY, key }),
          error: messageFrom(err),
        }));
      }

      if (polling) timer = setTimeout(tick, POLL_MS);
    };

    tick();

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, live, visible, nonce]);

  // Rows for other filters are never shown.
  const current = state.key === key ? state : EMPTY;
  const { nextCursor } = current;

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);

    // Ignore the answer if the list changed while it was on its way.
    const stillCurrent = (previous) =>
      previous.key === key && previous.nextCursor === nextCursor;

    try {
      const { data } = await api.get("/logs", {
        params: { ...JSON.parse(key), cursor: nextCursor },
      });

      setState((previous) =>
        stillCurrent(previous)
          ? {
              ...previous,
              logs: [...previous.logs, ...data.logs],
              nextCursor: data.nextCursor,
              error: "",
            }
          : previous
      );
    } catch (err) {
      console.error(err);
      setState((previous) =>
        stillCurrent(previous)
          ? { ...previous, error: messageFrom(err) }
          : previous
      );
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [key, nextCursor]);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  return {
    logs: current.logs,
    error: current.error,
    loading: !current.loaded && !current.error,
    hasMore: Boolean(nextCursor),
    loadingMore,
    loadMore,
    refresh,
  };
}
