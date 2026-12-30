import { signedIn } from '../utils/session'

// Leaves out controls that change data when the account is read-only.
// Display only: the server refuses the request either way.
export default function WriteOnly({ children }) {
  return signedIn().role === 'viewer' ? null : children
}
