/**
 * Where this plugin keeps its own data.
 *
 * The plugin used to write everything under `~/.dsh` (C: on Windows). That
 * fills the system drive — the dedicated browser profile alone is ~95 MB and
 * the generated-image cache grows without bound — so all plugin-owned files
 * now live under the DeepSeek Harness home (`$DSH_HOME`), exactly like
 * `dsh-connect-workbuddy`'s account-pool and credential stores do.
 *
 * Precedence, highest first (mirrors workbuddy's `resolveDshHome`):
 *
 *   1. `DSH_DOUBAO_DATA_DIR` — explicit escape hatch, for scripted setups
 *   2. `$DSH_HOME`           — the harness home (E: on this machine)
 *   3. `~/.dsh`              — last resort, the historical default
 *
 * A blank `$DSH_HOME` counts as unset, so an empty override can never resolve
 * to the current working directory.
 *
 * @module dsh-connect-doubao/paths
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Env var that overrides the plugin's data directory. */
export const DATA_DIR_ENV = 'DSH_DOUBAO_DATA_DIR'
/** Env var the Harness itself uses for its home. */
export const DSH_HOME_ENV = 'DSH_HOME'
/** Directory name of the default harness home under the OS home. */
export const DSH_HOME_DIR_NAME = '.dsh'
/** Subdirectory this plugin owns under the harness home. */
export const DOUBAO_DATA_SUBDIR = 'doubao-pro'

/** Expand `~`, `~/`, and `~\` against the operating-system home. */
function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/**
 * The directory this plugin stores its own files in.
 *
 * Pure of everything except the environment, so it is unit-testable.
 */
export function resolveDoubaoDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromData = env[DATA_DIR_ENV]
  if (typeof fromData === 'string' && fromData.trim().length > 0) {
    return resolve(expandHomePath(fromData.trim()))
  }
  const fromHome = env[DSH_HOME_ENV]
  if (typeof fromHome === 'string' && fromHome.trim().length > 0) {
    return join(resolve(expandHomePath(fromHome.trim())), DOUBAO_DATA_SUBDIR)
  }
  return join(homedir(), DSH_HOME_DIR_NAME, DOUBAO_DATA_SUBDIR)
}

/**
 * The legacy location: the plugin's old files, before the migration.
 *
 * Used only to MIGRATE them forward; new reads and writes never go here.
 */
export function legacyDoubaoDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(homedir(), DSH_HOME_DIR_NAME)
}

/**
 * Resolve a plugin-owned file path.
 *
 * Every consumer of a plugin-owned file MUST go through here (or through a
 * named helper built on top of it) so the data root is defined in exactly one
 * place. Direct `homedir()/.dsh/...` joins are a bug.
 */
export function doubaoDataPath(...segments: string[]): string {
  return join(resolveDoubaoDataDir(), ...segments)
}
