import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

export interface Resource<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  reload: () => Promise<void>;
  setData: (updater: (prev: T | undefined) => T | undefined) => void;
}

interface State<T> {
  path: string | null;
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
}

/**
 * GET a path and keep the last good data on screen while refreshing, so lists do not flash empty.
 * Pass `null` to skip. Out-of-order responses are ignored, and data from a previous path is never shown.
 */
export function useResource<T>(path: string | null, pollMs = 0): Resource<T> {
  const [state, setState] = useState<State<T>>({
    path,
    data: undefined,
    error: undefined,
    loading: path !== null,
  });
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (path === null) return;
    const id = ++latest.current;
    setState((s) => ({ ...s, path, loading: true, data: s.path === path ? s.data : undefined }));
    try {
      const result = await api<T>(path);
      if (id !== latest.current) return;
      setState({ path, data: result, error: undefined, loading: false });
    } catch (e) {
      if (id !== latest.current) return;
      setState((s) => ({
        ...s,
        path,
        error: e instanceof Error ? e : new Error(String(e)),
        loading: false,
      }));
    }
  }, [path]);

  useEffect(() => {
    const counter = latest;
    void load();
    if (!pollMs) return () => void counter.current++;
    const t = setInterval(() => void load(), pollMs);
    return () => {
      clearInterval(t);
      counter.current++;
    };
  }, [load, pollMs]);

  const setData = useCallback((updater: (prev: T | undefined) => T | undefined) => {
    setState((s) => ({ ...s, data: updater(s.data) }));
  }, []);

  const current = state.path === path;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: current ? state.loading : path !== null,
    reload: load,
    setData,
  };
}
