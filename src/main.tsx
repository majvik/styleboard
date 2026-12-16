import React from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import App from './App'
import './styles.css'
import './scrollbars.css'
import './field-focus.css'
import './chrome-theme.css'
import './modal-controls.css'
import { installStyleboardScrollbars } from './scrollbars'

const stopScrollbars = installStyleboardScrollbars(document)
if (import.meta.hot) import.meta.hot.dispose(stopScrollbars)

const root = document.getElementById('root')!
createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)

// Keep the annotation toolbar out of production, tunnels and link-based review.
// No sync endpoint: feedback is copied explicitly from the local editor.
if (import.meta.env.DEV && window.top === window &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  const localEditor = () => !location.search && !location.hash &&
    (location.pathname === '/' || location.pathname === '/index.html')
  if (localEditor()) {
    let disposed = false
    let unmount: (() => void) | undefined
    const dispose = () => {
      disposed = true
      unmount?.()
      window.removeEventListener('hashchange', dispose)
      window.removeEventListener('popstate', dispose)
    }
    window.addEventListener('hashchange', dispose)
    window.addEventListener('popstate', dispose)
    import.meta.hot?.dispose(dispose)
    void import('agentation').then(({ Agentation }) => {
      if (disposed || !localEditor()) return
      const host = document.createElement('div')
      document.body.appendChild(host)
      const toolbar = createRoot(host)
      unmount = () => {
        toolbar.unmount()
        host.remove()
      }
      toolbar.render(<Agentation />)
    }).catch(() => console.warn('Local annotation toolbar unavailable.'))
  }
}
