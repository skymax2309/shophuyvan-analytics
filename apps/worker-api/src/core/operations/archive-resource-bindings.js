export function resolveArchiveResources(env) {
  const useLogPair = Boolean(env?.LOG_DB && env?.LOG_R2)
  return {
    database: useLogPair ? env.LOG_DB : (env?.DB || null),
    storage: useLogPair ? env.LOG_R2 : (env?.STORAGE || null),
    database_binding: useLogPair ? 'LOG_DB' : (env?.DB ? 'DB' : ''),
    storage_binding: useLogPair ? 'LOG_R2' : (env?.STORAGE ? 'STORAGE' : '')
  }
}

export function resolveArchiveDb(env) {
  return resolveArchiveResources(env).database
}

export function resolveArchiveStorage(env) {
  return resolveArchiveResources(env).storage
}

export function describeArchiveBindings(env) {
  const resources = resolveArchiveResources(env)
  return {
    database_binding: resources.database_binding,
    storage_binding: resources.storage_binding
  }
}
