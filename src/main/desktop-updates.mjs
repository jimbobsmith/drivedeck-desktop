// Checks never download or install. Keep consent/failure paths independently testable.
export function supportsAutomaticInstallation ({ packaged, platform, packageType, appImage }) {
  return packaged && ((platform === 'win32' && packageType === 'nsis') || (platform === 'linux' && !!appImage))
}

// Why this copy cannot update itself, as a fixed word (never a path).
export function manualReason ({ packaged, platform, packageType, appImage }) {
  if (supportsAutomaticInstallation({ packaged, platform, packageType, appImage })) return undefined
  if (!packaged) return 'development'
  if (platform === 'win32') return 'not-installer'
  if (platform === 'linux') return 'not-appimage'
  return 'platform'
}

// electron-updater error codes worth naming; anything else is 'other'.
const FAILURE_REASONS = {
  ERR_UPDATER_NO_PUBLISHED_VERSIONS: 'no-release',
  ERR_UPDATER_INVALID_RELEASE_FEED: 'feed',
  ERR_UPDATER_CHANNEL_FILE_NOT_FOUND: 'metadata',
  ERR_UPDATER_LATEST_VERSION_NOT_FOUND: 'metadata',
  ERR_UPDATER_INVALID_UPDATE_INFO: 'metadata',
  ERR_CHECKSUM_MISMATCH: 'checksum',
  ERR_UPDATER_INVALID_SIGNATURE: 'signature'
}
const NETWORK_CODES = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_INTERNET_DISCONNECTED', 'ERR_NETWORK_CHANGED', 'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_TIMED_OUT', 'ERR_PROXY_CONNECTION_FAILED'])

export function failureReason (error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (FAILURE_REASONS[code]) return FAILURE_REASONS[code]
  if (NETWORK_CODES.has(code)) return 'offline'
  const message = typeof error?.message === 'string' ? error.message : ''
  if (/net::ERR_|ENOTFOUND|ETIMEDOUT|ECONNRE|EAI_AGAIN/.test(message)) return 'offline'
  if (/\b40[134]\b|\b429\b|rate limit/i.test(message)) return 'github'
  return 'other'
}

export class DesktopUpdates {
  constructor (updater, { supported, version, confirmDownload, confirmInstall, reason, now = () => Date.now() }) {
    this.updater = updater
    this.confirmDownload = confirmDownload
    this.confirmInstall = confirmInstall
    this.supported = supported
    this.busy = false
    this.now = now
    this.state = { code: supported ? 'idle' : 'manual', current: version, ...(supported ? {} : { reason: reason ?? 'platform' }) }
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    updater.allowDowngrade = false
    updater.allowPrerelease = true
    updater.channel = 'alpha'
    // Setting channel enables downgrades in electron-updater; override it after.
    updater.allowDowngrade = false
    updater.logger = null
    updater.on('checking-for-update', () => this.set('checking'))
    updater.on('update-available', info => this.set('available', { version: info.version, checkedAt: this.now() }))
    updater.on('update-not-available', info => this.set('current', { latest: info?.version, checkedAt: this.now() }))
    updater.on('download-progress', info => this.set('downloading', { percent: Math.max(0, Math.min(100, Math.floor(info.percent || 0))) }))
    updater.on('update-downloaded', info => this.set('downloaded', { version: info.version }))
    updater.on('error', error => this.set('failed', { reason: failureReason(error), checkedAt: this.now() }))
    updater.on('update-cancelled', () => this.set('available'))
  }

  set (code, extra = {}) {
    const { current, version, checkedAt } = this.state
    this.state = { current, version, checkedAt, ...extra, code }
  }

  async run (action) {
    if (action === 'status') return { ...this.state }
    if (!this.supported || this.busy) return { ...this.state }
    if (!['check', 'download', 'install'].includes(action)) return { code: 'invalid_action' }
    this.busy = true
    try {
      if (action === 'check' && !['downloaded', 'downloading'].includes(this.state.code)) {
        this.set('checking')
        await this.updater.checkForUpdates()
      } else if (action === 'download' && this.state.code === 'available') {
        if (await this.confirmDownload(this.state.version)) {
          this.set('downloading', { percent: 0 })
          await this.updater.downloadUpdate()
        }
      } else if (action === 'install' && this.state.code === 'downloaded') {
        if (await this.confirmInstall(this.state.version)) this.updater.quitAndInstall(false, true)
      }
    } catch (error) {
      this.set('failed', { reason: failureReason(error), checkedAt: this.now() })
    } finally {
      this.busy = false
    }
    return { ...this.state }
  }
}
