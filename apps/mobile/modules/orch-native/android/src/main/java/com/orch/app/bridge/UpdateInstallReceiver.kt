package com.orch.app.bridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build

class UpdateInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra(Intent.EXTRA_INTENT)
      }
      if (confirmIntent != null) {
        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
          context.startActivity(confirmIntent)
        } catch (_: Throwable) {
          OrchNativeEventBus.emitInstallStatus(false, "Unable to launch package installer confirmation")
        }
      }
    } else if (status == PackageInstaller.STATUS_SUCCESS) {
      OrchNativeEventBus.emitInstallStatus(true, null)
    } else {
      val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
      OrchNativeEventBus.emitInstallStatus(false, message ?: "Install failed ($status)")
    }
  }
}
