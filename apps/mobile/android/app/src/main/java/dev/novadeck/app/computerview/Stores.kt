package dev.novadeck.app.computerview

import androidx.webkit.ProfileStore

/** WebView's own profiles: each computer's store is one. Main thread only, as WebView asks. */
class WebViewProfiles : Profiles {
    private val store get() = ProfileStore.getInstance()

    override fun names(): Set<String> = store.allProfileNames.toSet()

    override fun create(id: String) {
        store.getOrCreateProfile(id)
    }

    override fun delete(id: String) {
        try {
            store.deleteProfile(id)
        } catch (_: IllegalStateException) {
            // WebView won't delete a profile this process has loaded. `names()` still lists it,
            // so its record stays and the next cold start deletes it.
        }
    }
}
