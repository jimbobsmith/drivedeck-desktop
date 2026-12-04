<template>
  <FtSettingsSection :title="$t('MediaSync.Title')">
    <p>{{ $t('MediaSync.Description') }}</p>
    <p
      role="status"
      aria-live="polite"
    >
      {{ statusText }}
    </p>
    <p v-if="status.enabled && status.account">
      {{ status.deviceName ? $t('MediaSync.SignedInAsDevice', { account: status.account, device: status.deviceName }) : $t('MediaSync.SignedInAs', { account: status.account }) }}
    </p>
    <p v-if="status.enabled && status.libraryEnabled">
      {{ status.listsEnabled ? $t('MediaSync.ListsOn') : $t('MediaSync.ListsWaiting') }}
    </p>
    <template v-if="!status.enabled">
      <h4>{{ $t('MediaSync.AccountTitle') }}</h4>
      <p>{{ $t('MediaSync.AccountHelp') }}</p>
      <label for="media-sync-address">{{ $t('MediaSync.Address') }}</label>
      <input
        id="media-sync-address"
        v-model="address"
        type="url"
        autocomplete="off"
        spellcheck="false"
        maxlength="256"
        :disabled="busy"
      >
      <label for="media-sync-username">{{ $t('MediaSync.Username') }}</label>
      <input
        id="media-sync-username"
        v-model="username"
        type="text"
        autocomplete="username"
        autocapitalize="none"
        spellcheck="false"
        maxlength="64"
        :disabled="busy"
      >
      <label for="media-sync-password">{{ $t('MediaSync.Password') }}</label>
      <input
        id="media-sync-password"
        v-model="password"
        type="password"
        autocomplete="current-password"
        maxlength="128"
        :disabled="busy"
      >
      <label for="media-sync-label">{{ $t('MediaSync.DeviceName') }}</label>
      <input
        id="media-sync-label"
        v-model="label"
        type="text"
        autocomplete="off"
        maxlength="96"
        :disabled="busy"
      >
      <FtButton
        :label="$t('MediaSync.SignIn')"
        :disabled="busy || !address.trim() || !username.trim() || !password || !label.trim()"
        @click="run('sign-in')"
      />
      <FtButton
        :label="$t('MediaSync.CreateAccount')"
        :disabled="busy || !address.trim()"
        @click="run('register')"
      />
      <details>
        <summary>{{ $t('MediaSync.CodeInstead') }}</summary>
        <p>{{ $t('MediaSync.SignInHelp') }}</p>
        <label for="media-sync-code">{{ $t('MediaSync.Code') }}</label>
        <input
          id="media-sync-code"
          v-model="code"
          type="text"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          maxlength="40"
          :disabled="busy"
        >
        <FtButton
          :label="$t('MediaSync.SignInWithCode')"
          :disabled="busy || !address.trim() || !code.trim() || !label.trim()"
          @click="run('connect')"
        />
      </details>
      <details>
        <summary>{{ $t('MediaSync.FileInstead') }}</summary>
        <label for="media-sync-passphrase">{{ $t('MediaSync.Passphrase') }}</label>
        <input
          id="media-sync-passphrase"
          v-model="passphrase"
          type="password"
          autocomplete="off"
          maxlength="128"
          :disabled="busy"
        >
        <FtButton
          :label="$t('MediaSync.Import')"
          :disabled="busy"
          @click="run('import')"
        />
      </details>
    </template>
    <template v-else>
      <FtButton
        v-if="!status.profilesEnabled"
        :label="$t('MediaSync.EnableProfiles')"
        :disabled="busy"
        @click="run('enable-profiles')"
      />
      <FtButton
        v-if="!status.libraryEnabled"
        :label="$t('MediaSync.EnableLibrary')"
        :disabled="busy"
        @click="run('enable-library')"
      />
      <FtButton
        :label="$t('MediaSync.Sync')"
        :disabled="busy"
        @click="run('sync')"
      />
      <FtButton
        v-if="status.autoSync"
        :label="$t('MediaSync.PauseAuto')"
        :disabled="busy"
        @click="run('auto-sync-off')"
      />
      <FtButton
        v-else
        :label="$t('MediaSync.ResumeAuto')"
        :disabled="busy"
        @click="run('auto-sync-on')"
      />
      <template v-if="status.conflicts">
        <p>{{ $t('MediaSync.Conflict') }}</p>
        <FtButton
          :label="$t('MediaSync.KeepLocal')"
          :disabled="busy"
          @click="run('keep-local')"
        />
        <FtButton
          :label="$t('MediaSync.UseRemote')"
          :disabled="busy"
          @click="run('use-remote')"
        />
      </template>
    </template>
    <FtButton
      v-if="status.enabled || status.code === 'secret_unavailable'"
      :label="$t('MediaSync.Disconnect')"
      :disabled="busy"
      @click="run('disconnect')"
    />
  </FtSettingsSection>
</template>
<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import FtSettingsSection from './FtSettingsSection/FtSettingsSection.vue'
import FtButton from './FtButton/FtButton.vue'
const { t } = useI18n()
const status = ref({ enabled: false, code: 'disconnected' })
const passphrase = ref('')
const address = ref('')
const code = ref('')
const username = ref('')
const password = ref('')
const label = ref('DD FreeTube')
const busy = ref(false)
const statusText = computed(() => {
  const messages = { invalid_credentials: t('MediaSync.WrongPassword'), account_locked: t('MediaSync.AccountLocked'), legacy_password: t('MediaSync.SignInOnSiteFirst'), password_change_required: t('MediaSync.ChoosePasswordFirst'), library_needs_unlock: t('MediaSync.UnlockOnPortalFirst'), vault_unreadable: t('MediaSync.UnlockOnPortalFirst'), account_key_unreadable: t('MediaSync.WrongPassword'), invalid_username: t('MediaSync.UsernameInvalid'), invalid_connect_code: t('MediaSync.CodeRejected'), invalid_code: t('MediaSync.CodeInvalid'), invalid_service_address: t('MediaSync.AddressInvalid'), verified_transport_required: t('MediaSync.AddressInvalid'), invalid_device_label: t('MediaSync.DeviceNameInvalid'), rate_limited: t('MediaSync.TooManyAttempts'), device_quota: t('MediaSync.DeviceQuota'), profiles_upgrade_required: t('MediaSync.ProfilesUpgrade'), unsupported_profiles_version: t('MediaSync.ProfilesUpgrade'), profile_not_portable: t('MediaSync.ProfilesLimit'), library_upgrade_required: t('MediaSync.LibraryUpgrade'), lists_upgrade_required: t('MediaSync.ListsUpgrade'), unsupported_lists_version: t('MediaSync.ListsUpgrade'), outbox_full: t('MediaSync.OutboxFull'), sync_rate_limited: t('MediaSync.SyncRateLimited'), record_quota: t('MediaSync.RecordQuota'), playlist_not_portable: t('MediaSync.LibraryLimit'), invalid_playlist_name: t('MediaSync.LibraryLimit'), disconnected: t('MediaSync.Disconnected'), ready: t('MediaSync.Ready'), server_generation_changed: t('MediaSync.Restored'), synced: t('MediaSync.Synced'), pending: t('MediaSync.Pending'), conflict: t('MediaSync.Conflict'), offline: t('MediaSync.Offline'), restored_service: t('MediaSync.Restored') }
  const base = messages[status.value.code] ?? t('MediaSync.Failed')
  if (!status.value.enabled) return base
  const auto = status.value.autoSync ? t('MediaSync.AutoOn') : t('MediaSync.AutoOff')
  const last = status.value.lastSyncAt ? ' ' + t('MediaSync.LastSynced', { time: new Date(status.value.lastSyncAt).toLocaleString() }) : ''
  return `${base}${last} ${auto}`
})
async function run(action) {
  if (busy.value) return
  if (['disconnect', 'keep-local', 'use-remote', 'enable-library', 'enable-profiles'].includes(action) && !window.confirm(action === 'enable-library' ? t('MediaSync.LibraryConfirm') : action === 'enable-profiles' ? t('MediaSync.ProfilesConfirm') : t('MediaSync.Confirm'))) return
  busy.value = true
  const input = action === 'connect'
    ? { address: address.value, code: code.value, label: label.value }
    : action === 'sign-in'
      ? { address: address.value, username: username.value, password: password.value, label: label.value }
      : action === 'register' ? { address: address.value } : passphrase.value
  try {
    status.value = await window.ftElectron.mediaSync(action, input)
    if ((action === 'connect' || action === 'sign-in') && status.value.enabled) { code.value = ''; address.value = ''; username.value = '' }
  } catch { status.value = { ...status.value, code: 'failed' } } finally { passphrase.value = ''; password.value = ''; busy.value = false }
}
// Automatic sync runs in the background, so refresh the local status (no network) while this page is open.
let refresh
onMounted(() => { run('status'); refresh = setInterval(async () => { if (!busy.value) { try { status.value = await window.ftElectron.mediaSync('status') } catch { /* keep the last status */ } } }, 15000) })
onBeforeUnmount(() => clearInterval(refresh))
</script>
