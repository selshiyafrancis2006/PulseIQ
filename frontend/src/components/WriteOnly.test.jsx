import { startSession } from '../utils/session';
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import WriteOnly from './WriteOnly'
import MonitorToolbar from './uptime/MonitorToolbar'

const signInAs = (role) =>
  startSession({ token: `x.${btoa(JSON.stringify({ email: 'a@b.co', role }))}.y` })

afterEach(() => {
  cleanup()
  localStorage.clear()
})

test('a viewer does not get write controls', () => {
  signInAs('viewer')
  render(<WriteOnly><button>Delete</button></WriteOnly>)
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
})

test.each(['owner', 'editor'])('an %s gets write controls', (role) => {
  signInAs(role)
  render(<WriteOnly><button>Delete</button></WriteOnly>)
  expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
})

test('the monitor toolbar hides Add from a viewer', () => {
  signInAs('viewer')
  render(<MonitorToolbar search="" tagFilter="" onSearchChange={() => {}} onTagFilterChange={() => {}} />)
  expect(screen.queryByRole('button', { name: /add/i })).toBeNull()
})
