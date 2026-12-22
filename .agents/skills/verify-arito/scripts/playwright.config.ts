import path from 'node:path'
import config from '../../../../apps/account/tests/e2e/playwright.config'

export default {
  ...config,
  testDir: path.resolve('tests/e2e'),
  globalSetup: './doctor.ts',
}
