// Round-robin keeps the first category from crowding out the others.
export function mixVideos(groups) {
  const seen = new Set()
  const rows = []
  const count = Math.max(0, ...groups.map(group => group.length))
  for (let i = 0; i < count; i++) {
    for (const group of groups) {
      const video = group[i]
      if (video?.videoId && !seen.has(video.videoId)) {
        seen.add(video.videoId)
        rows.push(video)
      }
    }
  }
  return rows
}

export function homeSections(backend, hideTrending, hidePopular) {
  if (backend === 'local') {
    return hideTrending ? [] : ['gaming', 'sports', 'podcasts']
  }
  return backend === 'invidious' && !hidePopular ? ['popular'] : []
}
