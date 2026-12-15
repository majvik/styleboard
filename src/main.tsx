import React from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import App from './App'
import './styles.css'
import './compact-board.css'
import './scrollbars.css'
import './field-focus.css'
import { installStyleboardScrollbars } from './scrollbars'

const stopScrollbars = installStyleboardScrollbars(document)
if (import.meta.hot) import.meta.hot.dispose(stopScrollbars)

const root = document.getElementById('root')!
createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
