import { useCallback, useEffect, useRef, useState } from "react";
import api from "../services/api";
import usePageVisible from "./usePageVisible";

const POLL_MS = 15000;

// Log volume for the same filters as the list. Polls only while live.
export default function useLogHistogram(params, live) {
  const key = JSON.stringify(params);
  const visible = usePageVisible();

  const [state, setState] = useState({ key: null, data: null, error: false });
  const [nonce, setNonce] = useState(0);
  const loadedRef = useRef("");

  useEffect(() => {
    const request = `${nonce}|${key}`;
    const polling = live && visible;

    if (!polling && loadedRef.current === request) return undefined;

    const controller = new AbortController();
    let timer = null;

    const tick = async () => {
      try {
        const { data } = await api.get("/logs/histogram", {
          params: JSON.parse(key),
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        loadedRef.current = request;
        setState({ key, data, error: false });
      } catch (err) {
        if (controller.signal.aborted) return;

        console.error(err);
        setState((previous) => ({
          key,
          data: previous.key === key ? previous.data : null,
          error: true,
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

  const current = state.key === key ? state : { data: null, error: false };
  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  return { data: current.data, error: current.error, refresh };
}
