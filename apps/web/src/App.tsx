import { Link, Navigate, Outlet, useLocation, useNavigate, useParams, type RouteObject } from 'react-router-dom'
import { lazy, Suspense, useEffect, useState } from 'react'

import { AppLayout, WorkspaceProvider } from './components/AppLayout'
import { CourseRouteGuard } from './components/CourseGate'
import { useWorkspaceState } from './features/workspace/useWorkspaceState'
import { api } from './api'
import { CourseLibraryPage } from './pages/CourseLibraryPage'
import { CourseDetailPage } from './pages/CourseDetailPage'
import { HomePage } from './pages/HomePage'
import { RecycleBinPage } from './pages/RecycleBinPage'
import { RouteErrorPage } from './components/RouteErrorPage'
import { LegacyNotebookRedirect as LegacyNotebookRedirectV2 } from './features/notebook-workspace/LegacyNotebookRedirect'
import { AuthGate, AuthPage, ResetPasswordPage, VerifyEmailPage } from './features/auth/AuthPages'
import { UserSystemAdminPage } from './features/auth/UserSystemAdminPage'
import { loadAssistantPage, loadForestPage, loadNotebookPage, scheduleWorkspaceWarmup } from './features/navigation/routePreload'

const ForestPage = lazy(() => loadForestPage().then((module) => ({ default: module.ForestPage })))
const AssistantPage = lazy(() => loadAssistantPage().then((module) => ({ default: module.AssistantPage })))
const NotebookPage = lazy(() => loadNotebookPage().then((module) => ({ default: module.NotebookPage })))
const AiCanvasPage = lazy(() => import('./features/ai-canvas/AiCanvasPage').then((module) => ({ default: module.AiCanvasPage })))

function RouteSuspenseFallback({ label }: { label: string }) {
  return <div className="route-suspense-shell" role="status" aria-live="polite"><span>{label}</span></div>
}

export function LegacyMaterialsRedirect() {
  const { courseId } = useParams<{ courseId: string }>()
  const location = useLocation()
  const requestedNotebook = new URLSearchParams(location.search).get('notebook')
  const [target, setTarget] = useState<string>()
  useEffect(() => {
    if (!courseId) { setTarget('/courses'); return }
    let active = true
    void api.listNotebooks(courseId).then((notebooks) => {
      if (!active) return
      const notebook = requestedNotebook
        ? notebooks.find((item) => item.id === requestedNotebook)
        : notebooks[0]
      setTarget(notebook ? `/courses/${courseId}/notebooks/${notebook.id}` : `/courses/${courseId}`)
    }).catch(() => { if (active) setTarget(`/courses/${courseId}`) })
    return () => { active = false }
  }, [courseId, requestedNotebook])
  return target ? <Navigate to={target} replace /> : <p role="status">正在打开课程笔记本…</p>
}

function NotFoundPage() {
  return (
    <section className="route-state-card">
      <span className="route-state-symbol">404</span>
      <h1>没有找到这个页面</h1>
      <p>请从首页选择课程和功能。</p>
      <Link className="primary-button link-button" to="/">返回首页</Link>
    </section>
  )
}

const DESKTOP_AUTH_PATHS = new Set(['/auth/verify', '/account/reset-password', '/account'])

export function desktopDeepLinkTarget(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'notebuddy:' || url.hostname !== 'auth' || !DESKTOP_AUTH_PATHS.has(url.pathname)) {
      return null
    }
    return `${url.pathname}${url.search}`
  } catch {
    return null
  }
}

export function AppRoot() {
  const navigate = useNavigate()
  useEffect(() => {
    window.noteBuddyDesktop?.onDeepLink((rawUrl) => {
      const target = desktopDeepLinkTarget(rawUrl)
      if (target) navigate(target, { replace: true })
    })
  }, [navigate])
  return <Outlet />
}

function AuthenticatedWorkspace() {
  const workspace = useWorkspaceState()
  useEffect(() => scheduleWorkspaceWarmup(), [])
  return <WorkspaceProvider value={workspace}><Outlet /></WorkspaceProvider>
}

export const appRoutes: RouteObject[] = [{
  element: <AppRoot />,
  errorElement: <RouteErrorPage />,
  children: [
    { path: '/auth', element: <AuthPage /> },
    { path: '/auth/verify', element: <VerifyEmailPage /> },
    { path: '/account/reset-password', element: <ResetPasswordPage /> },
    {
      element: <AuthGate><AuthenticatedWorkspace /></AuthGate>,
      children: [{
        element: <AppLayout />,
        children: [
      // 账户弹层由 AppLayout 统一渲染（含 /account 深链）。这里不再挂载第二份 AccountPage，
      // 避免直接访问 /account 时出现重复的菜单与详情、重复请求和两份未保存草稿状态。
      { path: '/account' },
      { path: '/admin/user-system', element: <UserSystemAdminPage /> },
      { path: '/account/claim', element: <Navigate to="/account" replace /> },
      { index: true, element: <HomePage /> },
      { path: '/courses', element: <CourseLibraryPage /> },
      { path: '/notebooks/unbound/:notebookId', element: <Suspense fallback={<RouteSuspenseFallback label="正在打开笔记本…" />}><NotebookPage /></Suspense>, errorElement: <RouteErrorPage /> },
      { path: '/notebooks/:notebookId', element: <Suspense fallback={<RouteSuspenseFallback label="正在打开笔记…" />}><NotebookPage /></Suspense>, errorElement: <RouteErrorPage /> },
      { path: '/recycle', element: <RecycleBinPage /> },
      { path: '/forest', element: <Suspense fallback={<RouteSuspenseFallback label="正在打开知识森林…" />}><ForestPage /></Suspense>, errorElement: <RouteErrorPage /> },
      { path: '/ai-canvas', element: <Suspense fallback={<RouteSuspenseFallback label="正在打开 AI 画布…" />}><AiCanvasPage /></Suspense>, errorElement: <RouteErrorPage /> },
      { path: '/courses/:courseId', element: <CourseRouteGuard><CourseDetailPage /></CourseRouteGuard> },
      { path: '/notes', element: <Navigate to="/courses?view=notes" replace /> },
      { path: '/courses/:courseId/notebook', element: <CourseRouteGuard><LegacyNotebookRedirectV2 /></CourseRouteGuard> },
      { path: '/courses/:courseId/notebooks/:notebookId', element: <CourseRouteGuard><Suspense fallback={<RouteSuspenseFallback label="正在打开笔记本…" />}><NotebookPage /></Suspense></CourseRouteGuard>, errorElement: <RouteErrorPage /> },
      { path: '/courses/:courseId/notes', element: <Navigate to="/courses" replace /> },
      { path: '/courses/:courseId/notes/:noteId', element: <Navigate to="/courses" replace /> },
      { path: '/courses/:courseId/materials', element: <CourseRouteGuard><LegacyMaterialsRedirect /></CourseRouteGuard> },
      { path: '/courses/:courseId/assistant', element: <CourseRouteGuard><Suspense fallback={<RouteSuspenseFallback label="正在打开 AI 答疑…" />}><AssistantPage /></Suspense></CourseRouteGuard>, errorElement: <RouteErrorPage /> },
      { path: '*', element: <NotFoundPage /> },
        ],
      }],
    },
  ],
}]

export default AppRoot
