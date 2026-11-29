-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.orch.app.**$$serializer { *; }
-keepclassmembers class com.orch.app.** {
    *** Companion;
}
-keepclasseswithmembers class com.orch.app.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keepattributes Signature, Exceptions
-keep,allowobfuscation,allowshrinking class kotlin.coroutines.Continuation
-keep class com.orch.app.OrchApplication { *; }
-keep class com.orch.app.update.UpdateInstallReceiver { *; }
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-dontwarn com.sun.jna.**
-keep class uniffi.** { *; }
-keep,includedescriptorclasses class org.rustls.platformverifier.** { *; }
