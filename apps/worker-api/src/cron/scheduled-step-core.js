export async function runNonBlockingScheduledStep(stepName, operation, logger = console) {
  try {
    return {
      ok: true,
      value: await operation(),
      error_message: ''
    }
  } catch (error) {
    const errorMessage = error?.message || String(error)
    logger.error(`[CRON] ${stepName} failed: ${errorMessage}`)
    return {
      ok: false,
      value: null,
      error_message: errorMessage
    }
  }
}
