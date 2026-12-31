import { startSession } from '../utils/session';
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import Dialog from './Dialog'
import GettingStarted from './GettingStarted'
import { createProcessRule } from '../services/alert.service'
import { apiFetch } from '../utils/apiFetch'

vi.mock('../utils/apiFetch', () => ({ apiFetch: vi.fn() }))

const token = (role) => `x.${btoa(JSON.stringify({ role }))}.x`

afterEach(() => localStorage.clear())

test('a dialog traps focus, closes on Escape and restores focus', () => {
  const opener = document.body.appendChild(document.createElement('button'))
  opener.focus()
  const onClose = vi.fn()
  const { unmount } = render(
    <Dialog label="Demo" onClose={onClose}>
      <button type="button">First</button>
      <button type="button">Last</button>
    </Dialog>
  )

  screen.getByText('Last').focus()
  fireEvent.keyDown(document, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByText('First'))

  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).toHaveBeenCalled()

  unmount()
  expect(document.activeElement).toBe(opener)
  opener.remove()
})

test('onboarding shows steps to an owner and none to a viewer', () => {
  startSession({ token: token('owner') })
  const owner = render(<MemoryRouter><GettingStarted /></MemoryRouter>)
  expect(screen.getAllByRole('link')).toHaveLength(4)
  owner.unmount()

  startSession({ token: token('viewer') })
  render(<MemoryRouter><GettingStarted /></MemoryRouter>)
  expect(screen.queryByRole('link')).toBeNull()
})

test('process watch rules are sent to the route the server mounts', async () => {
  apiFetch.mockResolvedValue({ ok: true, json: async () => ({}) })
  await createProcessRule({})
  expect(apiFetch.mock.calls[0][0]).toMatch(/\/api\/process-rules$/)
})
