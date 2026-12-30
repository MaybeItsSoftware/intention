# Keep WebView JS-bridge methods; they're only called via reflection from JS.
# Covers WebAppInterface and the anonymous JS-interface object in
# BackgroundJsHelper (the background WebView's "AndroidInterface").
# Credential Manager finds its Play services provider by reflection.
-if class androidx.credentials.CredentialManager
-keep class androidx.credentials.playservices.** { *; }

-keepclassmembers class uk.co.maybeitssoftware.intention.** {
    @android.webkit.JavascriptInterface <methods>;
}
