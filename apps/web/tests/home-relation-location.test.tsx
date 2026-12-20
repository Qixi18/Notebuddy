import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { afterEach, test, expect, vi } from 'vitest'
import { HomePage } from '../src/pages/HomePage'
import { WorkspaceProvider, type WorkspaceContextValue } from '../src/components/AppLayout'
vi.mock('../src/api', () => ({api:{getForest:async()=>({courses:[]}),listNotebooks:async()=>[],listUnboundNotebooks:async()=>[]}}))
afterEach(cleanup)
test('首页保留知识森林入口',async()=>{
 render(<MemoryRouter><WorkspaceProvider value={{courses:[],coursesLoading:false} as unknown as WorkspaceContextValue}><Routes><Route path="/" element={<HomePage/>}/><Route path="/forest" element={<h1>知识森林</h1>}/></Routes></WorkspaceProvider></MemoryRouter>)
 fireEvent.click(await screen.findByRole('link',{name:'管理在学课程 →'}))
 expect(screen.getByRole('heading',{name:'知识森林'})).toBeTruthy()
})
