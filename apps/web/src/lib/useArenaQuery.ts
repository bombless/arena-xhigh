import { useCallback, useEffect, useReducer } from 'react';
import { ApiClientError } from './api';

interface QueryState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  trigger: number;
}

type QueryAction<T> =
  | { type: 'START' }
  | { type: 'SUCCESS'; data: T }
  | { type: 'ERROR'; error: string }
  | { type: 'RETRY' };

function reducer<T>(state: QueryState<T>, action: QueryAction<T>): QueryState<T> {
  switch (action.type) {
    case 'START':
      return { ...state, loading: true, error: null };
    case 'SUCCESS':
      return { ...state, data: action.data, loading: false, error: null };
    case 'ERROR':
      return { ...state, loading: false, error: action.error };
    case 'RETRY':
      return { ...state, loading: true, error: null, trigger: state.trigger + 1 };
  }
}

export function useArenaQuery<T>(
  fetcher: () => Promise<T>,
  deps: readonly unknown[],
  fallbackError: string,
): {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  setData: (next: T) => void;
} {
  const [state, dispatch] = useReducer(reducer<T>, {
    data: null,
    loading: true,
    error: null,
    trigger: 0,
  });

  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => {
        if (!active) return null;
        dispatch({ type: 'START' });
        return fetcher();
      })
      .then((result) => {
        if (!active || result === null) return;
        dispatch({ type: 'SUCCESS', data: result });
      })
      .catch((err: unknown) => {
        if (!active) return;
        const msg = err instanceof ApiClientError ? err.message : fallbackError;
        dispatch({ type: 'ERROR', error: msg });
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, state.trigger]);

  const reload = useCallback(() => {
    dispatch({ type: 'RETRY' });
  }, []);

  const setData = useCallback((next: T) => {
    dispatch({ type: 'SUCCESS', data: next });
  }, []);

  return {
    data: state.data,
    loading: state.loading,
    error: state.error,
    reload,
    setData,
  };
}
