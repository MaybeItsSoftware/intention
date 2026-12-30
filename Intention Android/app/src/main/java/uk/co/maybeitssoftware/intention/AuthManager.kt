package uk.co.maybeitssoftware.intention

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import android.os.Bundle
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import org.json.JSONObject

/**
 * The native half of signing in. Google refuses sign-in inside a WebView, so
 * Google goes through the system's Credential Manager and Apple through the
 * phone's own browser; neither happens in the app's web view. What comes back
 * is handed to the shared page, which gives it to the background.
 */
object AuthManager {
    private const val CREDENTIAL_TIMEOUT_MS = 120_000L

    private var waiting: ((JSONObject) -> Unit)? = null
    private val main = Handler(Looper.getMainLooper())

    fun google(activity: Activity, serverClientId: String, done: (JSONObject) -> Unit) {
        main.post {
            val request = GetCredentialRequest.Builder()
                .addCredentialOption(GetSignInWithGoogleOption.Builder(serverClientId).build())
                .build()
            CredentialManager.create(activity).getCredentialAsync(
                activity,
                request,
                null,
                ContextCompat.getMainExecutor(activity),
                object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                    override fun onResult(result: GetCredentialResponse) {
                        done(idToken(result))
                    }

                    override fun onError(e: GetCredentialException) {
                        done(failed())
                    }
                }
            )
        }
    }

    private fun idToken(result: GetCredentialResponse): JSONObject {
        val credential = result.credential
        if (credential !is CustomCredential ||
            credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
        ) return failed()
        return try {
            JSONObject().put("idToken", GoogleIdTokenCredential.createFrom(credential.data).idToken)
        } catch (e: Exception) {
            failed()
        }
    }

    /** Opens [url] in the browser and waits for it to come back to intention://auth. */
    fun browser(activity: Activity, url: String, done: (JSONObject) -> Unit) {
        main.post {
            if (!url.startsWith("https://appleid.apple.com/")) {
                done(failed())
                return@post
            }
            // A sign-in abandoned in the browser never comes back; the next one
            // answers it so its page is not left waiting.
            waiting?.invoke(failed())
            waiting = done
            try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            } catch (e: ActivityNotFoundException) {
                waiting = null
                done(failed())
                return@post
            }
            main.postDelayed({
                if (waiting === done) {
                    waiting = null
                    done(failed())
                }
            }, CREDENTIAL_TIMEOUT_MS)
        }
    }

    fun redirected(url: String) {
        val done = waiting ?: return
        waiting = null
        done(JSONObject().put("url", url))
    }

    private fun failed() = JSONObject().put("error", "Sign-in did not finish.")
}

/**
 * Where the browser lands after Sign in with Apple. It takes the address,
 * brings Intention's task forward and goes away. The answer is useless to
 * anyone who did not start the sign-in: the page checks its own state, and the
 * token only works with a nonce that never left this app.
 */
class AuthRedirectActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        intent?.data?.let { AuthManager.redirected(it.toString()) }
        packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
        finish()
    }
}
