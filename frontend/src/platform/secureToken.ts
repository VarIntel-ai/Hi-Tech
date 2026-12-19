/**
 * The sign-in token inside the Android app is kept in Android's secure storage (the Keystore),
 * not in the web page's storage, so another app or a copied phone backup cannot read it.
 *
 * Secure storage is slow to reach (it answers later, not at once), while every request needs
 * the token straight away. So the app reads it once at start (loadToken, before any screen
 * shows), keeps it in memory, and writes changes back in the background.
 * In a browser none of this runs: the token stays in localStorage as before.
 */
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin'

const KEY = 'erp.token'
let token: string | null = null

export const memoryToken = {
  get: () => token,
  set(value: string | null) {
    token = value
    const done = value ? SecureStoragePlugin.set({ key: KEY, value }) : SecureStoragePlugin.remove({ key: KEY })
    // Removing a key that was never set fails; nothing to do then.
    done.catch(() => {})
  },
}

/** Read the saved token into memory. Called once when the app opens. */
export async function loadToken() {
  try {
    token = (await SecureStoragePlugin.get({ key: KEY })).value || null
  } catch {
    token = null // nothing saved yet
  }
}
