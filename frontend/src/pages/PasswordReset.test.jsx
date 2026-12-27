import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PasswordReset from './PasswordReset'

const show = (mode) => render(<MemoryRouter><PasswordReset mode={mode} /></MemoryRouter>)

describe('PasswordReset', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    window.location.hash = ''
  })

  it('sends the token from the link with the new password', async () => {
    window.location.hash = '#token=abc'
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: 'Password changed.' }) })
    vi.stubGlobal('fetch', fetch)
    show('reset')

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-new-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Password changed.')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ token: 'abc', password: 'a-new-password' })
  })

  it('says so when the link has no token', () => {
    show('reset')
    expect(screen.getByText(/link is incomplete/)).toBeInTheDocument()
  })
})
