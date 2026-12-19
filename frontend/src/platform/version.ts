/**
 * The Android app's version, and whether the server still works with it.
 *
 * Screens inside an installed app only change when the person updates the app from Google Play,
 * while the server changes for everyone at once. So before sign-in the app asks the server
 * (GET /api/app/version/) which versions it accepts: older than min_version must update first;
 * older than latest_version only gets a note that an update is available.
 */

/** Raised with every Play release (also versionName in mobile/android/app/build.gradle). */
export const APP_VERSION = '1.0.0'

export interface ServerVersions {
  min_version: string
  latest_version: string
}

export type VersionState = 'ok' | 'update-available' | 'update-required'

function parts(version: string): number[] {
  return version.trim().split('.').map((p) => Number.parseInt(p, 10) || 0)
}

/** -1, 0 or 1, comparing "1.10.0" with "1.9.3" number by number (so 1.10 is newer than 1.9). */
export function compareVersions(a: string, b: string): number {
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0
}

export function versionState(app: string, server: ServerVersions): VersionState {
  if (compareVersions(app, server.min_version) < 0) return 'update-required'
  if (compareVersions(app, server.latest_version) < 0) return 'update-available'
  return 'ok'
}
