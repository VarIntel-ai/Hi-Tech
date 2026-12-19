import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { ApiError } from './api/client'
import { AppGate } from './components/AppGate'
import { NativeBridge } from './platform/NativeBridge'
import { SessionProvider } from './auth/session'
import * as Tooltip from './alignui/tooltip'
import { ThemeProvider } from './theme'
import './index.css'

const queryClient: QueryClient = new QueryClient({
  // Any save, authorisation or cancellation can change where a document sits in its flow: the process chain
  // cards on screen refetch after every successful change.
  mutationCache: new MutationCache({ onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['/gate/process-chain'] }) } }),
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
    },
  },
})

const root = document.getElementById('root')!
// index.html blocks the app on a phone whose web viewer is too old, and shows an "update" note instead.
if (root.dataset.blocked !== 'old-webview') createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <Tooltip.Provider delayDuration={300}>
        <QueryClientProvider client={queryClient}>
          <AppGate>
            <BrowserRouter>
              <NativeBridge />
              <SessionProvider>
                <App />
              </SessionProvider>
            </BrowserRouter>
          </AppGate>
        </QueryClientProvider>
      </Tooltip.Provider>
    </ThemeProvider>
  </StrictMode>,
)
