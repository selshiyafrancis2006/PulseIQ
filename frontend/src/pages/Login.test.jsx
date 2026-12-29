import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import Login from './Login'

afterEach(() => vi.unstubAllGlobals())

const renderPage = open => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ open }) })))
  render(<MemoryRouter><Login /></MemoryRouter>)
}

test('offers sign-up when registration is open', () => {
  renderPage(true)

  expect(screen.getByRole('button', { name: 'Sign Up' })).toBeTruthy()
})

test('hides sign-up when registration is off', async () => {
  renderPage(false)

  await waitFor(() => expect(screen.queryByRole('button', { name: 'Sign Up' })).toBeNull())
})
