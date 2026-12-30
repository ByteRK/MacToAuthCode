import type { DeploymentMode } from '../api/types'

/** Anything the server does not explicitly mark as a mirror keeps the classic behaviour. */
export function normalizeDeploymentMode(value: unknown): DeploymentMode {
  return value === 'mirror' ? 'mirror' : 'normal'
}

/** Older backends omit the flag; mirror implies distribution is off, normal implies it is on. */
export function normalizeDistributionEnabled(mode: DeploymentMode, value: unknown): boolean {
  if (typeof value === 'boolean') return value
  return mode !== 'mirror'
}

/**
 * Routes and navigation entries declare the deployment modes they belong to.
 * An omitted/empty list means the entry is available in every mode.
 */
export function allowsDeploymentMode(modes: readonly DeploymentMode[] | undefined, mode: DeploymentMode): boolean {
  return !modes || modes.length === 0 || modes.includes(mode)
}
