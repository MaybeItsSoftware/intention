package uk.co.maybeitssoftware.intention

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

// Prompts the user when they install a new launchable app that wasn't already
// auto-linked to a blocked website. Gives two one-tap actions on the
// notification itself ("Add intention" / "Leave open"), and tapping the body
// opens Intention's Blocked apps card with an inline prompt for that app.
object NewAppPrompt {
    private const val TAG = "NewAppPrompt"
    private const val CHANNEL_ID = "intention_new_apps"
    private const val NOTIFICATION_ID_BASE = 0x2A00

    internal const val ACTION_ADD = "uk.co.maybeitssoftware.intention.NEW_APP_ADD"
    internal const val ACTION_DISMISS = "uk.co.maybeitssoftware.intention.NEW_APP_DISMISS"
    internal const val EXTRA_PACKAGE = "package_name"
    internal const val EXTRA_LABEL = "app_label"

    internal fun notificationIdFor(packageName: String): Int =
        NOTIFICATION_ID_BASE + (packageName.hashCode() and 0x7fff)

    internal fun shouldNotify(
        packageName: String,
        ownPackage: String,
        isLaunchable: Boolean,
        shouldPromptFromJs: Boolean
    ): Boolean = packageName.isNotBlank() && packageName != ownPackage && isLaunchable && shouldPromptFromJs

    fun notify(context: Context, packageName: String, label: String): Boolean {
        val app = context.applicationContext
        val compat = NotificationManagerCompat.from(app)
        if (!compat.areNotificationsEnabled()) {
            Log.d(TAG, "New app $packageName installed, but notifications are off")
            return false
        }
        val manager = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                "New apps",
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "Asks whether to put newly installed apps behind an intention."
            }
        )
        val displayName = label.ifBlank { packageName }
        val notifId = notificationIdFor(packageName)

        val openIntent = Intent(app, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
            data = Uri.parse("intention://new-app/${Uri.encode(packageName)}")
            putExtra(MainActivity.EXTRA_SECTION, "intentions")
            putExtra(MainActivity.EXTRA_NEW_APP_PKG, packageName)
            putExtra(MainActivity.EXTRA_NEW_APP_LABEL, displayName)
        }
        val openPending = PendingIntent.getActivity(
            app,
            notifId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val addPending = PendingIntent.getBroadcast(
            app,
            notifId,
            Intent(app, NewAppPromptReceiver::class.java).apply {
                action = ACTION_ADD
                data = Uri.parse("intention://new-app/add/${Uri.encode(packageName)}")
                putExtra(EXTRA_PACKAGE, packageName)
                putExtra(EXTRA_LABEL, displayName)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val dismissPending = PendingIntent.getBroadcast(
            app,
            notifId,
            Intent(app, NewAppPromptReceiver::class.java).apply {
                action = ACTION_DISMISS
                data = Uri.parse("intention://new-app/dismiss/${Uri.encode(packageName)}")
                putExtra(EXTRA_PACKAGE, packageName)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(app, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Put $displayName behind an intention?")
            .setContentText("Add a daily limit for $displayName, or leave it open.")
            .setContentIntent(openPending)
            .addAction(0, "Add intention", addPending)
            .addAction(0, "Leave open", dismissPending)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build()

        return try {
            compat.notify(notifId, notification)
            true
        } catch (e: SecurityException) {
            Log.w(TAG, "Could not post new-app notification for $packageName", e)
            false
        }
    }

    fun cancel(context: Context, packageName: String) {
        NotificationManagerCompat.from(context.applicationContext)
            .cancel(notificationIdFor(packageName))
    }
}

class NewAppPromptReceiver : BroadcastReceiver() {
    companion object {
        private const val TAG = "NewAppPromptReceiver"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val pkg = intent.getStringExtra(NewAppPrompt.EXTRA_PACKAGE) ?: return
        val app = context.applicationContext
        NewAppPrompt.cancel(app, pkg)
        when (intent.action) {
            NewAppPrompt.ACTION_ADD -> {
                val label = intent.getStringExtra(NewAppPrompt.EXTRA_LABEL) ?: pkg
                val message = JSONObject()
                    .put("action", "addNewAppIntention")
                    .put("packageName", pkg)
                    .put("label", label)
                BackgroundJsHelper.init(app)
                BackgroundJsHelper.sendMessage(message.toString()) { response ->
                    Log.d(TAG, "Added intention for $pkg: $response")
                }
            }
            NewAppPrompt.ACTION_DISMISS -> {
                val message = JSONObject()
                    .put("action", "dismissNewAppPrompt")
                    .put("packageName", pkg)
                BackgroundJsHelper.init(app)
                BackgroundJsHelper.sendMessage(message.toString()) { response ->
                    Log.d(TAG, "Dismissed new-app prompt for $pkg: $response")
                }
            }
        }
    }
}
