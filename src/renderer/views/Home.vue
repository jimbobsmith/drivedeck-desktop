<template>
  <main class="browseHome">
    <nav
      class="topics"
      :aria-label="t('Channel.Home.Home')"
    >
      <button
        v-for="key in filters"
        :key="key"
        type="button"
        :aria-pressed="key === selected"
        @click="selected = key"
      >
        {{ labels[key] }}
      </button>
      <RouterLink to="/subscriptions">
        {{ t('Subscriptions.Subscriptions') }}
      </RouterLink>
      <RouterLink to="/history">
        {{ t('History.History') }}
      </RouterLink>
      <button
        v-if="sections.length"
        class="refreshHome"
        type="button"
        :disabled="loading"
        @click="load(true)"
      >
        {{ t('BrowseHome.Refresh') }}
      </button>
    </nav>
    <FtElementList
      v-if="videos.length"
      :data="videos"
    />
    <FtLoader v-else-if="loading" />
    <p
      v-else
      role="status"
    >
      {{ sections.length ? t('BrowseHome.Empty') : t('BrowseHome.Hidden') }}
    </p>
  </main>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import FtElementList from '../components/FtElementList/FtElementList.vue'
import FtLoader from '../components/FtLoader/FtLoader.vue'
import store from '../store/index'
import { getLocalTrending } from '../helpers/api/local'
import { getInvidiousPopularFeed } from '../helpers/api/invidious'
import { homeSections, mixVideos } from './home-feed.mjs'

const { t } = useI18n()
const labels = computed(() => ({
  all: t('BrowseHome.All'),
  gaming: t('Trending.Gaming'),
  sports: t('Trending.Sports'),
  podcasts: t('Channel.Podcasts.Podcasts'),
  popular: t('Most Popular')
}))
const sections = homeSections(store.getters.getBackendPreference,
  store.getters.getHideTrendingVideos, store.getters.getHidePopularVideos)
const filters = sections.length > 1 ? ['all', ...sections] : sections
const selected = ref(filters[0])
const results = shallowRef({})
const videos = computed(() => {
  const pages = selected.value === 'all' ? sections : [selected.value]
  return mixVideos(pages.map(page => results.value[page] || []))
})
const loading = ref(false)
let disposed = false

// Use the selected provider and its existing cache. Changing chips never
// starts another request, and one unavailable feed cannot hide the rest.
async function load(refresh = false) {
  if (loading.value || !sections.length) { return }
  loading.value = true
  const region = store.getters.getRegion.toUpperCase()
  await Promise.allSettled(sections.map(async page => {
    const popular = page === 'popular'
    const cached = popular ? store.getters.getPopularCache : store.getters.getTrendingCache[page]
    const fetchPage = refresh || !cached?.length
    const value = fetchPage
      ? await (popular ? getInvidiousPopularFeed() : getLocalTrending(region, page))
      : cached
    if (disposed || !Array.isArray(value)) { return }
    results.value = { ...results.value, [page]: value }
    if (!fetchPage) { return }
    if (popular) {
      store.commit('setPopularCache', value)
      store.commit('setLastPopularRefreshTimestamp', new Date())
    } else {
      store.commit('setTrendingCache', { page, value })
      store.commit('setLastTrendingRefreshTimestamp', { page, timestamp: new Date() })
    }
  }))
  loading.value = false
}

onMounted(() => load())
onUnmounted(() => { disposed = true })
</script>
