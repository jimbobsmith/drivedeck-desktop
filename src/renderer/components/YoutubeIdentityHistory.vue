<template>
  <FtSettingsSection :title="t('IdentityHistory.Title')">
    <p
      role="status"
      aria-live="polite"
    >
      {{ statusText }}
    </p>
    <p>{{ t('IdentityHistory.Description') }}</p>

    <template v-if="view.addresses.length > 0">
      <h4>{{ t('IdentityHistory.Addresses') }}</h4>
      <div class="tableScroll">
        <table class="addresses">
          <thead>
            <tr>
              <th scope="col">
                {{ t('IdentityHistory.Verdict') }}
              </th>
              <th scope="col">
                {{ t('IdentityHistory.Server') }}
              </th>
              <th scope="col">
                {{ t('IdentityHistory.Address') }}
              </th>
              <th scope="col">
                {{ t('IdentityHistory.Played') }}
              </th>
              <th scope="col">
                {{ t('IdentityHistory.Blocked') }}
              </th>
              <th scope="col">
                {{ t('IdentityHistory.Worked') }}
              </th>
              <th scope="col">
                {{ t('IdentityHistory.TimeToBlock') }}
              </th>
              <th scope="col">
                {{ t('IdentityHistory.LastBlock') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in view.addresses"
              :key="item.key"
              :class="{ current: isCurrent(item) }"
            >
              <td :class="['verdict', item.verdict]">
                <span aria-hidden="true">{{ VERDICT_MARKS[item.verdict] }}</span>
                {{ verdictText(item.verdict) }}
              </td>
              <td>{{ item.servers.join(', ') || DASH }}</td>
              <td>{{ item.ip || DASH }}</td>
              <td>{{ item.plays }}</td>
              <td>{{ item.blocks }}</td>
              <td>{{ item.worked === null ? DASH : `${item.worked}%` }}</td>
              <td>{{ formatDuration(item.medianTimeToBlockMs) || DASH }}</td>
              <td>{{ item.lastBlockAt ? when(item.lastBlockAt) : DASH }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="view.events.length > 0">
      <h4>{{ t('IdentityHistory.Events') }}</h4>
      <ol class="events">
        <li
          v-for="(event, index) in shownEvents"
          :key="`${event.at}-${index}`"
          :class="['event', event.type, event.result ?? '']"
        >
          <span
            class="mark"
            aria-hidden="true"
          >{{ EVENT_MARKS[event.type] }}</span>
          <time :datetime="new Date(event.at).toISOString()">{{ when(event.at) }}</time>
          <span>{{ describe(event) }}</span>
        </li>
      </ol>
    </template>

    <FtFlexBox v-if="view.events.length > 0">
      <FtButton
        v-if="view.events.length > EVENTS_SHOWN"
        :label="showAll ? t('IdentityHistory.ShowRecent') : t('IdentityHistory.ShowAll', { count: view.events.length })"
        @click="showAll = !showAll"
      />
      <FtButton
        :label="t('IdentityHistory.Copy')"
        :icon="['fas', 'copy']"
        @click="copy"
      />
      <FtButton
        :label="t('IdentityHistory.Clear')"
        text-color="var(--destructive-text-color)"
        background-color="var(--destructive-color)"
        :icon="['fas', 'trash']"
        @click="showClearPrompt = true"
      />
    </FtFlexBox>
    <FtPrompt
      v-if="showClearPrompt"
      :label="t('IdentityHistory.ClearQuestion')"
      :option-names="[t('Yes, Delete'), t('Cancel')]"
      :option-values="['clear', 'cancel']"
      is-first-option-destructive
      @click="onClearAnswer"
    />
  </FtSettingsSection>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import FtButton from './FtButton/FtButton.vue'
import FtFlexBox from './ft-flex-box/ft-flex-box.vue'
import FtPrompt from './FtPrompt/FtPrompt.vue'
import FtSettingsSection from './FtSettingsSection/FtSettingsSection.vue'
import { copyToClipboard } from '../helpers/utils'
import { EVENT_MARKS, formatDuration, historyAsText, VERDICT_MARKS } from '../helpers/identity-history.mjs'

const EVENTS_SHOWN = 40
// Shown for a value that is not known.
const DASH = '–'

const { t, locale } = useI18n()

const view = ref({ current: { server: '', ip: '', since: null }, addresses: [], events: [] })
const loaded = ref(false)
const showAll = ref(false)
const showClearPrompt = ref(false)
const now = ref(Date.now())

const shownEvents = computed(() => (showAll.value ? view.value.events : view.value.events.slice(0, EVENTS_SHOWN)))

const currentAddress = computed(() => {
  const { ip, server } = view.value.current
  return view.value.addresses.find(item => (ip ? item.ip === ip : server && item.key === `server:${server}`))
})

const statusText = computed(() => {
  if (!loaded.value) return t('IdentityHistory.Loading')
  const { server, ip, since } = view.value.current
  if (view.value.events.length === 0 && !server && !ip) return t('IdentityHistory.Empty')
  const where = [server, ip].filter(Boolean).join(' · ') || t('IdentityHistory.UnknownAddress')
  const parts = [t('IdentityHistory.Now', { where })]
  if (since) parts.push(t('IdentityHistory.SinceSwitch', { duration: formatDuration(now.value - since) }))
  const item = currentAddress.value
  if (item) {
    parts.push(item.blocks > 0
      ? t('IdentityHistory.CurrentBlocked', { plays: item.plays, blocks: item.blocks, verdict: verdictText(item.verdict) })
      : t('IdentityHistory.CurrentClean', { plays: item.plays }))
  }
  return parts.join(' ')
})

function isCurrent (item) {
  return item === currentAddress.value
}

function verdictText (verdict) {
  switch (verdict) {
    case 'good': return t('IdentityHistory.VerdictGood')
    case 'blocked': return t('IdentityHistory.VerdictBlocked')
    case 'mixed': return t('IdentityHistory.VerdictMixed')
    default: return t('IdentityHistory.VerdictNew')
  }
}

function when (at) {
  return new Date(at).toLocaleString(locale.value, { dateStyle: 'short', timeStyle: 'medium' })
}

function where (event) {
  return [event.server, event.ip].filter(Boolean).join(' · ') || t('IdentityHistory.UnknownAddress')
}

function blockKind (kind) {
  switch (kind) {
    case 'ip-block': return t('IdentityHistory.KindBotCheck')
    case 'rate-limit': return t('IdentityHistory.KindRateLimit')
    case 'stream-403': return t('IdentityHistory.KindStream403')
    default: return kind
  }
}

function describe (event) {
  const after = Number.isFinite(event.sinceSwitchMs)
    ? ` ${t('IdentityHistory.AfterSwitch', { duration: formatDuration(event.sinceSwitchMs) })}`
    : ''
  const visitor = event.visitor ? ` ${t('IdentityHistory.Visitor', { hash: event.visitor })}` : ''
  switch (event.type) {
    case 'block':
      return t('IdentityHistory.EventBlock', { kind: blockKind(event.kind), video: event.videoId || DASH, where: where(event) }) + after + visitor
    case 'play': {
      const token = event.poToken
        ? ` ${t('IdentityHistory.TokenMade', { duration: formatDuration(event.poTokenMs) || DASH })}`
        : ''
      return t('IdentityHistory.EventPlay', { video: event.videoId || DASH, where: where(event) }) + after + visitor + token
    }
    case 'switch': {
      const how = event.automatic ? t('IdentityHistory.Automatic') : t('IdentityHistory.ByHand')
      const from = [event.fromServer, event.fromIp].filter(Boolean).join(' · ') || t('IdentityHistory.UnknownAddress')
      const took = formatDuration(event.ms)
      switch (event.result) {
        case 'switched':
          return t('IdentityHistory.EventSwitched', { from, to: event.server || t('IdentityHistory.NewServer'), how, duration: took })
        case 'failed':
          return t('IdentityHistory.EventSwitchFailed', { how, message: event.message || t('ProtonSwitch.NoReason') })
        case 'no-answer':
          return t('IdentityHistory.EventSwitchNoAnswer', { how })
        default:
          return t('IdentityHistory.EventSwitchOther', { how, result: event.result })
      }
    }
    case 'reset': {
      const text = t('IdentityHistory.EventReset', { cookies: event.cookies })
      const old = event.visitorCookie ? ` ${t('IdentityHistory.OldVisitor', { hash: event.visitorCookie })}` : ''
      const failed = event.failed?.length ? ` ${t('IdentityHistory.ResetFailed', { steps: event.failed.join(', ') })}` : ''
      return text + old + failed
    }
    case 'token':
      return t('IdentityHistory.EventTokenFailed', { video: event.videoId || DASH, message: event.message || t('ProtonSwitch.NoReason') }) + visitor
    default:
      return event.type
  }
}

async function refresh () {
  try {
    const next = await window.ftElectron.identityLog('view')
    if (next && Array.isArray(next.events)) view.value = next
  } catch {}
  now.value = Date.now()
  loaded.value = true
}

function copy () {
  copyToClipboard(historyAsText(view.value, describe, when), { messageOnSuccess: t('IdentityHistory.Copied') })
}

async function onClearAnswer (value) {
  showClearPrompt.value = false
  if (value !== 'clear') return
  try { await window.ftElectron.identityLog('clear') } catch {}
  refresh()
}

let stopListening
let timer
onMounted(() => {
  refresh()
  stopListening = window.ftElectron.onIdentityLogChanged?.(refresh)
  // Keeps "time since the switch" current.
  timer = setInterval(() => { now.value = Date.now() }, 30000)
})
onBeforeUnmount(() => {
  stopListening?.()
  clearInterval(timer)
})
</script>

<style scoped>
.tableScroll {
  overflow-x: auto;
}

.addresses {
  border-collapse: collapse;
  inline-size: 100%;
}

.addresses th,
.addresses td {
  padding-block: 4px;
  padding-inline: 8px;
  text-align: start;
  white-space: nowrap;
}

.addresses tr.current {
  outline: 2px solid var(--accent-color);
}

.verdict.good {
  color: var(--success-color, #4caf50);
}

.verdict.blocked {
  color: var(--destructive-color);
}

.verdict.mixed {
  color: var(--warning-color, #ffa000);
}

.events {
  list-style: none;
  max-block-size: 420px;
  overflow-y: auto;
  padding-inline-start: 0;
}

.event {
  display: flex;
  gap: 8px;
  padding-block: 2px;
}

.event time {
  flex-shrink: 0;
  opacity: 0.8;
}

.event .mark {
  flex-shrink: 0;
  inline-size: 1.2em;
  text-align: center;
}

.event.block .mark,
.event.token .mark,
.event.switch.failed .mark {
  color: var(--destructive-color);
}

.event.play .mark {
  color: var(--success-color, #4caf50);
}
</style>
