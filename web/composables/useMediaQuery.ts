import { onBeforeUnmount, onMounted, ref } from 'vue'

/** Small reactive media-query helper used to swap dense tables for touch-friendly cards. */
export function useMediaQuery(query: string) {
  const matches = ref(typeof window !== 'undefined' ? window.matchMedia(query).matches : false)
  let media: MediaQueryList | undefined
  const update = (event: MediaQueryListEvent) => {
    matches.value = event.matches
  }

  onMounted(() => {
    media = window.matchMedia(query)
    matches.value = media.matches
    media.addEventListener('change', update)
  })

  onBeforeUnmount(() => {
    media?.removeEventListener('change', update)
  })

  return matches
}
