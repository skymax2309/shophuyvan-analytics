export function writeLine(value = '') {
  process.stdout.write(`${String(value ?? '')}\n`)
}

export function writeJson(value, space = 2) {
  process.stdout.write(`${JSON.stringify(value, null, space)}\n`)
}
