import React, { useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { useAppStore } from '@/store/useAppStore';

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 5 * 60_000,
            retry: 1
          }
        }
      })
  );

  // Switching between mock and live data must never show the other source's cached rows.
  const apiDataSource = useAppStore((s) => s.apiDataSource);
  const previousSource = useRef(apiDataSource);
  useEffect(() => {
    if (previousSource.current !== apiDataSource) {
      previousSource.current = apiDataSource;
      client.clear();
    }
  }, [apiDataSource, client]);

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export default QueryProvider;

