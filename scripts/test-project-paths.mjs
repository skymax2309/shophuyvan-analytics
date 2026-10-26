import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// One canonical local test path. No alternate E: repo copies or symlinks are created.
const analyticsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const shopHuyVanRoot = resolve(analyticsRoot, '..')
export const pythonAutomationRoot = resolve(shopHuyVanRoot, 'python-automation', 'oms_python')

export function pythonAutomationFile(relativeFile) {
  if (typeof relativeFile !== 'string' || !relativeFile.trim() || isAbsolute(relativeFile)) throw new TypeError('python_test_path_invalid')
  const result = resolve(pythonAutomationRoot, relativeFile)
  const back = relative(pythonAutomationRoot, result)
  if (!back || back === '..' || back.startsWith('..' + sep) || isAbsolute(back)) throw new TypeError('python_test_path_outside_root')
  return result
}
