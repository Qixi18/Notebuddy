import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'

import { appRoutes } from './App'
import '@fontsource-variable/noto-sans-sc/wght.css'
import 'katex/dist/katex.min.css'
import './styles/tokens.css'
import './styles.css'
import './redesign.css'
import './course-assistant.css'
import './assistant-workspace.css'
import './features/home/home.css'
import './features/home/home-courses.css'
import './garden-theme.css'
import './features/forest/botanical-surfaces.css'
import './dialogs.css'
import './features/auth/auth.css'
import './features/auth/account.css'
import './styles/controls.css'
import './features/forest/reading.css'
import './features/notebook-workspace/reading.css'
import './features/assistant/reading.css'

const router = createBrowserRouter(appRoutes)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
)
